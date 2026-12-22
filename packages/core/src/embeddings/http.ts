import { EmbeddingError } from "@rpi/shared";
import { EndpointError, GuardedFetchError, createGuardedFetch } from "../net";
import type { GuardedFetch, GuardedResponse } from "../net";
import type { EmbeddingKind, EmbeddingProvider } from "./provider";

/** Far above any real embeddings response (64 inputs × 3072 dimensions is about 4 MB). */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export interface HttpProviderOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Retries after the first attempt, for 429, 5xx and network errors. */
  maxRetries?: number;
  batchSize?: number;
  /** Hosts that may be called over plain http although they are not loopback (§12.8.2). */
  insecureHttpHosts?: readonly string[];
  /** Inspector version for the User-Agent. */
  version?: string;
}

interface ProviderRequest {
  url: string;
  body: unknown;
}

export interface HttpEndpoint {
  baseURL: string;
  /** Full Authorization value, when the provider has a key. */
  authorization?: string | undefined;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(response: GuardedResponse): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function bodySnippet(response: GuardedResponse): Promise<string> {
  const text = await response.text().catch(() => "");
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Shared batching, retry and timeout behaviour for `/embeddings`-style HTTP APIs. */
export abstract class HttpEmbeddingProvider implements EmbeddingProvider {
  abstract readonly id: string;
  private readonly guarded: GuardedFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly batchSize: number;

  protected constructor(
    protected readonly providerName: string,
    readonly dimensions: number,
    options: HttpProviderOptions,
    endpoint: HttpEndpoint,
  ) {
    this.sleep = options.sleep ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    try {
      // Every call goes through the outbound request policy: this origin only, no redirects, a
      // capped body, https off loopback (ARCHITECTURE §12.8.2).
      this.guarded = createGuardedFetch({
        baseUrl: endpoint.baseURL,
        maxResponseBytes: MAX_RESPONSE_BYTES,
        timeoutMs: this.timeoutMs,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.insecureHttpHosts ? { insecureHttpHosts: options.insecureHttpHosts } : {}),
        ...(options.version ? { version: options.version } : {}),
        ...(endpoint.authorization ? { authorization: endpoint.authorization } : {}),
      });
    } catch (cause) {
      if (!(cause instanceof EndpointError) && !(cause instanceof GuardedFetchError)) throw cause;
      throw new EmbeddingError(
        "EMBEDDING_FAILED",
        `The ${providerName} embeddings base URL ${cause.message}`,
        {
          hint:
            cause instanceof EndpointError && cause.rule === "insecure_http"
              ? "Use an https: URL, or list the host in insecureHttpHosts (RPI_INSECURE_HTTP_HOSTS) to accept plain http."
              : "Check the embeddings base URL (OPENAI_BASE_URL).",
          cause,
        },
      );
    }
    this.maxRetries = options.maxRetries ?? 3;
    this.batchSize = options.batchSize ?? 64;
  }

  protected abstract buildRequest(texts: string[], kind: EmbeddingKind): ProviderRequest;

  /** Set when the endpoint is plain http off loopback; added to the warnings of every run. */
  get transportWarning(): string | undefined {
    return this.guarded.insecureWarning;
  }

  /** Returns a setup hint when the provider cannot be used (e.g. missing API key). */
  protected abstract configurationProblem(): string | undefined;

  async embed(texts: string[], kind: EmbeddingKind): Promise<number[][]> {
    if (texts.length === 0) return [];
    const problem = this.configurationProblem();
    if (problem) {
      throw new EmbeddingError(
        "EMBEDDING_FAILED",
        `${this.providerName} embeddings are not configured`,
        {
          hint: problem,
        },
      );
    }
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      vectors.push(...(await this.embedBatch(texts.slice(i, i + this.batchSize), kind)));
    }
    return vectors;
  }

  private async embedBatch(texts: string[], kind: EmbeddingKind): Promise<number[][]> {
    const json = (await this.post(this.buildRequest(texts, kind))) as {
      data?: { index: number; embedding: number[] }[];
    };
    const data = Array.isArray(json.data) ? json.data : [];
    if (data.length !== texts.length) {
      throw new EmbeddingError(
        "EMBEDDING_FAILED",
        `${this.providerName} returned an unexpected response: expected ${texts.length} embeddings, got ${data.length}`,
      );
    }
    return [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }

  private async post({ url, body }: ProviderRequest): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < this.maxRetries;
      let response: GuardedResponse;
      let json: unknown;
      try {
        response = await this.guarded.request({ method: "POST", path: url, body });
        if (response.ok) json = await response.json();
      } catch (cause) {
        const rule = cause instanceof GuardedFetchError ? cause.rule : undefined;
        // A refusal by the policy is final; only transport failures are worth another attempt.
        const transient = rule === undefined || rule === "network" || rule === "timeout";
        if (transient && canRetry) {
          await this.sleep(500 * 2 ** attempt);
          continue;
        }
        if (rule === "timeout") {
          throw new EmbeddingError(
            "UPSTREAM_TIMEOUT",
            `${this.providerName} embeddings request timed out after ${this.timeoutMs} ms`,
            { cause },
          );
        }
        throw new EmbeddingError(
          "EMBEDDING_FAILED",
          transient
            ? `${this.providerName} embeddings request failed`
            : `${this.providerName} embeddings request refused: ${(cause as Error).message}`,
          { cause },
        );
      }

      if (response.ok) return json;

      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || !canRetry) {
        throw new EmbeddingError(
          "EMBEDDING_FAILED",
          `${this.providerName} embeddings request failed with HTTP ${response.status}: ${await bodySnippet(response)}`,
          { details: { status: response.status } },
        );
      }
      await this.sleep(retryAfterMs(response) ?? 500 * 2 ** attempt);
    }
  }
}

export function resolveDimensions(
  provider: string,
  model: string,
  known: Record<string, number>,
  explicit?: number,
) {
  const dimensions = explicit ?? known[model];
  if (!dimensions) {
    throw new EmbeddingError(
      "EMBEDDING_FAILED",
      `Unknown dimensions for ${provider} model "${model}"`,
      {
        hint: `Set embeddingDimensions for this model. Known models: ${Object.keys(known).join(", ")}`,
      },
    );
  }
  return dimensions;
}
