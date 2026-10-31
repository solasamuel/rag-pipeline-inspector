import Anthropic from "@anthropic-ai/sdk";
import { GenerationError } from "@rpi/shared";

export interface ClaudeClientOptions {
  apiKey?: string;
  /** Transport override, used for fixtures and recording. */
  fetch?: typeof globalThis.fetch;
  /** Overall deadline for one generation, including retries. Default 120 s. */
  timeoutMs?: number;
  /** SDK retries for 408/409/429/5xx. Default 2. */
  maxRetries?: number;
  baseURL?: string;
}

export interface GenerateInput {
  /** Sent verbatim as `system`. */
  system: string;
  /** Sent verbatim as the single user message. */
  user: string;
  model: string;
  maxTokens: number;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}

export interface GenerateResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
  warnings: string[];
}

const KEY_HINT =
  "Set ANTHROPIC_API_KEY to enable generation. Retrieval and prompt inspection still work without it.";

function apiMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? error.message;
}

function classify(cause: unknown, timedOut: boolean, timeoutMs: number): GenerationError {
  if (timedOut || cause instanceof Anthropic.APIConnectionTimeoutError) {
    return new GenerationError(
      "UPSTREAM_TIMEOUT",
      `Claude generation timed out after ${timeoutMs} ms`,
      { cause },
    );
  }
  if (cause instanceof Anthropic.APIUserAbortError) {
    return new GenerationError("GENERATION_FAILED", "Generation was cancelled", { cause });
  }
  if (cause instanceof Anthropic.APIConnectionError) {
    return new GenerationError("GENERATION_FAILED", "Could not reach the Claude API", {
      cause,
      hint: "Check your network connection.",
    });
  }
  if (cause instanceof Anthropic.APIError && cause.status !== undefined) {
    const message = `Claude API error ${cause.status}: ${apiMessage(cause)}`;
    if (cause.status === 429 || cause.status === 529) {
      return new GenerationError("RATE_LIMITED", message, {
        cause,
        hint: "Wait a moment and re-run.",
      });
    }
    if (cause.status === 401 || cause.status === 403) {
      return new GenerationError("GENERATION_FAILED", message, {
        cause,
        hint: "Check ANTHROPIC_API_KEY.",
      });
    }
    return new GenerationError("GENERATION_FAILED", message, { cause });
  }
  return new GenerationError(
    "GENERATION_FAILED",
    `Claude generation failed: ${(cause as Error)?.message ?? cause}`,
    { cause },
  );
}

/** Streams one Claude response for an already-built prompt. */
export class ClaudeClient {
  private readonly client: Anthropic | undefined;
  private readonly timeoutMs: number;

  constructor(options: ClaudeClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 120_000;
    if (options.apiKey) {
      this.client = new Anthropic({
        apiKey: options.apiKey,
        maxRetries: options.maxRetries ?? 2,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      });
    }
  }

  get configured(): boolean {
    return this.client !== undefined;
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    if (!this.client)
      throw new GenerationError("GENERATION_FAILED", "ANTHROPIC_API_KEY is not set", {
        hint: KEY_HINT,
      });

    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    try {
      const stream = this.client.messages.stream(
        {
          model: input.model,
          max_tokens: input.maxTokens,
          system: input.system,
          messages: [{ role: "user", content: input.user }],
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        },
        { signal },
      );
      if (input.onDelta) stream.on("text", input.onDelta);
      const message = await stream.finalMessage();

      const warnings: string[] = [];
      if (message.stop_reason === "max_tokens")
        warnings.push(`Response truncated at maxTokens (${input.maxTokens}).`);
      return {
        text: message.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join(""),
        model: message.model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        stopReason: message.stop_reason,
        warnings,
      };
    } catch (cause) {
      throw classify(cause, deadline.aborted, this.timeoutMs);
    }
  }
}
