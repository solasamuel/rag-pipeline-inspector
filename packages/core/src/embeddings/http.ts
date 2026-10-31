import { EmbeddingError } from "@rpi/shared";
import type { EmbeddingKind, EmbeddingProvider } from "./provider";

export interface HttpProviderOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Retries after the first attempt, for 429, 5xx and network errors. */
  maxRetries?: number;
  batchSize?: number;
}

interface ProviderRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function bodySnippet(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Shared batching, retry and timeout behaviour for `/embeddings`-style HTTP APIs. */
export abstract class HttpEmbeddingProvider implements EmbeddingProvider {
  abstract readonly id: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly batchSize: number;

  protected constructor(
    protected readonly providerName: string,
    readonly dimensions: number,
    options: HttpProviderOptions,
  ) {
    this.fetchImpl = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.sleep = options.sleep ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.batchSize = options.batchSize ?? 64;
  }

  protected abstract buildRequest(texts: string[], kind: EmbeddingKind): ProviderRequest;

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

  private async post({ url, headers, body }: ProviderRequest): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < this.maxRetries;
      const signal = AbortSignal.timeout(this.timeoutMs);
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
          signal,
        });
      } catch (cause) {
        if (canRetry) {
          await this.sleep(500 * 2 ** attempt);
          continue;
        }
        if (signal.aborted) {
          throw new EmbeddingError(
            "UPSTREAM_TIMEOUT",
            `${this.providerName} embeddings request timed out after ${this.timeoutMs} ms`,
            { cause },
          );
        }
        throw new EmbeddingError(
          "EMBEDDING_FAILED",
          `${this.providerName} embeddings request failed`,
          { cause },
        );
      }

      if (response.ok) return response.json();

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
