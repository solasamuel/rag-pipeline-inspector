import { GenerationError, createSseParser, estimateTokens } from "@rpi/shared";
import type { EndpointClass, ProviderTimings, TokenFigure } from "@rpi/shared";
import { EndpointError, classifyEndpoint } from "../net/endpoint";
import { EXTRA_HEADER_NAME, GuardedFetchError, createGuardedFetch } from "../net/guarded-fetch";
import type { GuardedFetch, GuardedResponse } from "../net/guarded-fetch";
import type { GenerateInput, GenerateResult } from "./claude-client";
import { modelOfProviderId } from "./provider";
import type { ContextWindow, GenerationProvider, StructuredCaller, TokenCounter } from "./provider";

/** `generationProviders["openai-chat"]` in the config file (ARCHITECTURE §19.2). */
export interface OpenAiChatSettings {
  /** The endpoint, including /v1. */
  baseURL: string;
  /** Deadline for one generation call. Default 600 s (§19.2.3). */
  timeoutMs?: number;
  /** Used when the server does not report one (§19.3). */
  contextWindow?: number;
  /** Header that carries the run id (§12.8.5). */
  traceHeader?: string;
  /** Fixed x- headers; values are configuration, never content. */
  extraHeaders?: Record<string, string>;
  /** From RPI_OPENAI_CHAT_API_KEY only. */
  apiKey?: string;
  /** Host names the operator declares private (§12.8.1). */
  privateHosts?: readonly string[];
  insecureHttpHosts?: readonly string[];
  /** Inspector version for the User-Agent. */
  version?: string;
  /** Transport override for tests; requests still go through the outbound guard. */
  fetch?: typeof globalThis.fetch;
}

export const DEFAULT_OPENAI_CHAT_TIMEOUT_MS = 600_000;
/** A streamed answer is text; 16 MiB is far beyond any max_tokens a run asks for. */
const MAX_CHAT_RESPONSE_BYTES = 16 * 1024 * 1024;
const SNIPPET_CHARS = 200;
/** /tokenize and /props answer at once; a slow one must not hold a run up. */
const AUX_TIMEOUT_MS = 10_000;
const NO_USAGE_WARNING = "The model server reported no token usage; token counts show 0.";

type ChatChunk = {
  model?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  timings?: Record<string, unknown>;
};

const STOP_REASONS: Record<string, string> = { stop: "end_turn", length: "max_tokens" };

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** llama-server's non-standard timings, read defensively: builds differ (§19.2.2). */
function timingsOf(raw: Record<string, unknown> | undefined): ProviderTimings {
  if (!raw || typeof raw !== "object") return { source: "none" };
  const fields = {
    promptPerSecond: finite(raw.prompt_per_second),
    predictedPerSecond: finite(raw.predicted_per_second),
    promptMs: finite(raw.prompt_ms),
    predictedMs: finite(raw.predicted_ms),
  };
  return {
    ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
    source: "llama.cpp-timings",
  };
}

const cancelled = (cause?: unknown) =>
  new GenerationError("GENERATION_FAILED", "Generation was cancelled", { cause });

/**
 * An OpenAI-compatible /v1/chat/completions endpoint such as llama-server (ARCHITECTURE §19.2).
 * No SDK: every call goes through the outbound guard, and the stream is read with the shared SSE
 * parser. The system prompt and user message are sent verbatim as the two messages.
 */
export class OpenAiChatProvider implements GenerationProvider {
  readonly id: string;
  readonly model: string;
  readonly endpointClass: EndpointClass;
  readonly configured = true;
  readonly timeoutMs: number;
  /** host:port, as error hints name it. */
  readonly host: string;
  private readonly serverRoot: string;
  private readonly guard: GuardedFetch;
  /**
   * The server's tokeniser over system + "\n" + user (§19.3). Not exact: the chat template adds
   * tokens this count does not see. Falls back to the shared estimate; never fails the run.
   */
  readonly tokenCounter: TokenCounter = {
    source: "provider-tokeniser",
    count: async ({ system, user, signal, traceId }): Promise<TokenFigure> => {
      const content = `${system}\n${user}`;
      try {
        const response = await this.guard.request({
          method: "POST",
          path: this.serverPath("/tokenize"),
          body: { content, with_pieces: false },
          timeoutMs: AUX_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
          ...(traceId !== undefined ? { traceId } : {}),
        });
        if (response.ok) {
          const body = (await response.json()) as { tokens?: unknown };
          if (Array.isArray(body.tokens)) {
            return { tokens: body.tokens.length, source: "provider-tokeniser", exact: false };
          }
        }
      } catch {
        // Fall back below.
      }
      return { tokens: estimateTokens(content), source: "estimate", exact: false };
    },
  };

  constructor(
    readonly settings: OpenAiChatSettings,
    model: string,
  ) {
    this.model = modelOfProviderId(model, "openai-chat");
    this.id = `openai-chat:${this.model}`;
    this.timeoutMs = settings.timeoutMs ?? DEFAULT_OPENAI_CHAT_TIMEOUT_MS;

    const names = [
      ...(settings.traceHeader !== undefined ? [settings.traceHeader] : []),
      ...Object.keys(settings.extraHeaders ?? {}),
    ];
    const refused = names.filter((name) => !EXTRA_HEADER_NAME.test(name));
    if (refused.length) {
      throw new GenerationError(
        "GENERATION_FAILED",
        `openai-chat header names ${refused.map((n) => `"${n}"`).join(", ")} are not allowed: header names must match x-[a-z0-9-]{1,48}`,
      );
    }
    try {
      this.endpointClass = classifyEndpoint(settings.baseURL, settings.privateHosts ?? []);
      this.guard = createGuardedFetch({
        baseUrl: settings.baseURL,
        maxResponseBytes: MAX_CHAT_RESPONSE_BYTES,
        timeoutMs: this.timeoutMs,
        ...(settings.fetch ? { fetch: settings.fetch } : {}),
        ...(settings.insecureHttpHosts ? { insecureHttpHosts: settings.insecureHttpHosts } : {}),
        ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
        ...(settings.traceHeader ? { traceHeader: settings.traceHeader } : {}),
        ...(settings.extraHeaders ? { extraHeaders: settings.extraHeaders } : {}),
        ...(settings.version ? { version: settings.version } : {}),
      });
    } catch (cause) {
      if (!(cause instanceof EndpointError) && !(cause instanceof GuardedFetchError)) throw cause;
      throw new GenerationError("GENERATION_FAILED", `The openai-chat baseURL ${cause.message}`, {
        cause,
      });
    }
    const base = new URL(settings.baseURL);
    this.host = base.host;
    this.serverRoot = `${base.origin}${base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
  }

  /**
   * Attribution pass 2 as JSON-schema output (§19.4): the tool's input schema becomes
   * response_format, which llama-server turns into a grammar. Output that is not JSON comes back
   * as undefined, so the caller's retry-once applies.
   */
  readonly structured: StructuredCaller = {
    kind: "openai-json-schema",
    call: async (input) => {
      let response: GuardedResponse;
      try {
        response = await this.guard.request({
          method: "POST",
          path: "/chat/completions",
          body: {
            model: this.model,
            messages: [
              { role: "system", content: input.system },
              { role: "user", content: input.user },
            ],
            max_tokens: input.maxTokens,
            stream: false,
            response_format: {
              type: "json_schema",
              json_schema: { name: input.tool.name, schema: input.tool.input_schema },
            },
          },
          ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.traceId !== undefined ? { traceId: input.traceId } : {}),
        });
      } catch (cause) {
        throw this.classify(cause);
      }
      if (!response.ok) throw await this.httpError(response);
      let body: { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] };
      try {
        body = (await response.json()) as typeof body;
      } catch (cause) {
        throw this.classify(cause);
      }
      const choice = body.choices?.[0];
      const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
      let output: unknown;
      if (typeof choice?.message?.content === "string") {
        try {
          output = JSON.parse(choice.message.content);
        } catch {
          output = undefined;
        }
      }
      return { output, stopReason: finish === null ? null : (STOP_REASONS[finish] ?? finish) };
    },
  };

  /** GET /props n_ctx, else the configured contextWindow, else unknown; never fails (§19.3). */
  async contextWindow(
    options: { signal?: AbortSignal; traceId?: string } = {},
  ): Promise<ContextWindow | undefined> {
    try {
      const response = await this.guard.request({
        method: "GET",
        path: this.serverPath("/props"),
        timeoutMs: AUX_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.traceId !== undefined ? { traceId: options.traceId } : {}),
      });
      if (response.ok) {
        const body = (await response.json()) as {
          default_generation_settings?: { n_ctx?: unknown };
        };
        const nCtx = body.default_generation_settings?.n_ctx;
        if (typeof nCtx === "number" && Number.isInteger(nCtx) && nCtx > 0) {
          return { tokens: nCtx, source: "props" };
        }
      }
    } catch {
      // Fall back below.
    }
    const configured = this.settings.contextWindow;
    return configured ? { tokens: configured, source: "config" } : undefined;
  }

  /**
   * llama-server serves /tokenize and /props beside /v1, not under it: with a base URL ending in
   * /v1 they are addressed at its parent, on the same origin, so the guard still allows them.
   */
  private serverPath(path: string): string {
    return `${this.serverRoot}${path}`;
  }

  /** Set when the endpoint is plain http off loopback; added to the warnings of every run. */
  get transportWarning(): string | undefined {
    return this.guard.insecureWarning;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const { signal } = input;
    let response: GuardedResponse;
    try {
      response = await this.guard.request({
        method: "POST",
        path: "/chat/completions",
        body: {
          model: this.model,
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: input.user },
          ],
          max_tokens: input.maxTokens,
          stream: true,
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        },
        accept: "text/event-stream",
        ...(signal ? { signal } : {}),
        ...(input.traceId !== undefined ? { traceId: input.traceId } : {}),
      });
    } catch (cause) {
      throw this.classify(cause);
    }
    if (!response.ok) throw await this.httpError(response);

    let text = "";
    let model = this.model;
    let finish: string | null = null;
    let usage: ChatChunk["usage"];
    let rawTimings: Record<string, unknown> | undefined;
    let done = false;
    const pending: string[] = [];
    const parser = createSseParser((message) => pending.push(message.data));

    const drain = () => {
      while (pending.length) {
        if (signal?.aborted) throw cancelled(signal.reason);
        const data = pending.shift()!;
        if (data === "[DONE]") {
          done = true;
          continue;
        }
        let chunk: ChatChunk;
        try {
          chunk = JSON.parse(data) as ChatChunk;
        } catch (cause) {
          throw new GenerationError(
            "GENERATION_FAILED",
            "The model server sent a stream event that is not JSON",
            { cause },
          );
        }
        if (typeof chunk.model === "string" && chunk.model) model = chunk.model;
        const choice = chunk.choices?.[0];
        const content = choice?.delta?.content;
        if (typeof content === "string" && content !== "") {
          text += content;
          input.onDelta?.(content);
        }
        if (typeof choice?.finish_reason === "string") finish = choice.finish_reason;
        if (chunk.usage) usage = chunk.usage;
        if (chunk.timings && typeof chunk.timings === "object") rawTimings = chunk.timings;
      }
    };

    const decoder = new TextDecoder();
    try {
      for await (const piece of response.chunks()) {
        if (signal?.aborted) throw cancelled(signal.reason);
        parser.push(decoder.decode(piece, { stream: true }));
        drain();
      }
      parser.push(decoder.decode());
      parser.end();
      drain();
    } catch (cause) {
      if (cause instanceof GenerationError) throw cause;
      throw this.classify(cause);
    }
    if (!done) {
      throw new GenerationError(
        "GENERATION_FAILED",
        "The model server's stream ended before [DONE]",
        { hint: "The answer may be cut short; check the server's log." },
      );
    }

    const warnings: string[] = [];
    const inputTokens = finite(usage?.prompt_tokens);
    const outputTokens = finite(usage?.completion_tokens);
    if (inputTokens === undefined && outputTokens === undefined) warnings.push(NO_USAGE_WARNING);
    const stopReason = finish === null ? null : (STOP_REASONS[finish] ?? finish);
    if (stopReason === "max_tokens") {
      warnings.push(`Response truncated at maxTokens (${input.maxTokens}).`);
    }
    return {
      text,
      model,
      inputTokens: inputTokens ?? 0,
      outputTokens: outputTokens ?? 0,
      stopReason,
      warnings,
      timings: timingsOf(rawTimings),
    };
  }

  /** Masks the key in text from the server, first 3 + … + last 4, as the scrubber does. */
  private scrub(text: string): string {
    const key = this.settings.apiKey;
    return key ? text.split(key).join(`${key.slice(0, 3)}…${key.slice(-4)}`) : text;
  }

  private async httpError(response: GuardedResponse): Promise<GenerationError> {
    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after");
      return new GenerationError("RATE_LIMITED", "The model server is rate limiting requests", {
        hint: retryAfter
          ? `Retry after ${retryAfter} s (Retry-After: ${retryAfter})`
          : "Wait a moment and re-run.",
      });
    }
    let snippet = "";
    try {
      snippet = (await response.text()).replace(/\s+/g, " ").trim();
    } catch {
      // The status alone is enough.
    }
    snippet = this.scrub(snippet).slice(0, SNIPPET_CHARS);
    return new GenerationError(
      "GENERATION_FAILED",
      `The model server answered ${response.status}${snippet ? `: ${snippet}` : ""}`,
    );
  }

  private classify(cause: unknown): GenerationError {
    if (cause instanceof GenerationError) return cause;
    if (!(cause instanceof GuardedFetchError)) {
      return new GenerationError(
        "GENERATION_FAILED",
        `Generation on ${this.host} failed: ${(cause as Error)?.message ?? cause}`,
        { cause },
      );
    }
    switch (cause.rule) {
      case "aborted":
        return cancelled(cause);
      case "timeout":
        return new GenerationError(
          "UPSTREAM_TIMEOUT",
          `Generation on ${this.host} timed out after ${this.timeoutMs} ms`,
          {
            cause,
            hint: `Raise generationProviders["openai-chat"].timeoutMs (now ${this.timeoutMs}) for a slow model, or lower maxTokens.`,
          },
        );
      case "network":
        return new GenerationError(
          "GENERATION_FAILED",
          `Could not reach the model server at ${this.host}${cause.code ? ` (${cause.code})` : ""}`,
          {
            cause,
            hint:
              cause.code === "ECONNREFUSED"
                ? `Is llama-server running on ${this.host}?`
                : `Check generationProviders["openai-chat"].baseURL.`,
          },
        );
      default:
        return new GenerationError("GENERATION_FAILED", cause.message, { cause });
    }
  }
}
