import Anthropic from "@anthropic-ai/sdk";
import { GenerationError } from "@rpi/shared";
import type { ProviderTimings } from "@rpi/shared";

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
  /** The run's id, for providers configured with a trace header (§12.8.5). Claude ignores it. */
  traceId?: string;
}

export interface GenerateResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
  warnings: string[];
  /** Server-reported speed, advisory; only providers that report it set it (§19.2.2). */
  timings?: ProviderTimings;
}

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: { type: "object"; [key: string]: unknown };
}

export interface ToolCallInput {
  system: string;
  user: string;
  model: string;
  maxTokens: number;
  tool: ToolDefinition;
  signal?: AbortSignal;
  /** Overrides the client's deadline for this call. */
  timeoutMs?: number;
  /** The run's id, for providers configured with a trace header (§12.8.5). Claude ignores it. */
  traceId?: string;
}

export interface ToolCallResult {
  /** The tool call's input, or undefined when Claude answered without calling the tool. */
  toolInput: unknown;
  stopReason: string | null;
}

export interface CountTokensInput {
  system: string;
  user: string;
  model: string;
  signal?: AbortSignal;
}

/** Anything that can ask Claude for one structured tool call. */
export interface ToolCaller {
  callTool(input: ToolCallInput): Promise<ToolCallResult>;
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
export class ClaudeClient implements ToolCaller {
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

  private requireClient(): Anthropic {
    if (!this.client)
      throw new GenerationError("GENERATION_FAILED", "ANTHROPIC_API_KEY is not set", {
        hint: KEY_HINT,
      });
    return this.client;
  }

  /**
   * One non-streaming request that offers a single strict tool. tool_choice stays "auto" and no
   * sampling parameters are sent: forced tool choice and temperature are rejected by some
   * current models, so callers check that the tool was called and retry instead.
   */
  async callTool(input: ToolCallInput): Promise<ToolCallResult> {
    const client = this.requireClient();
    const timeoutMs = input.timeoutMs ?? this.timeoutMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    try {
      const message = await client.messages.create(
        {
          model: input.model,
          max_tokens: input.maxTokens,
          system: input.system,
          messages: [{ role: "user", content: input.user }],
          tools: [{ ...input.tool, strict: true }],
          tool_choice: { type: "auto" },
        },
        { signal },
      );
      // Read blocks by type: models with adaptive thinking may put thinking blocks first.
      const call = message.content.find(
        (block) => block.type === "tool_use" && block.name === input.tool.name,
      );
      return {
        toolInput: call?.type === "tool_use" ? call.input : undefined,
        stopReason: message.stop_reason,
      };
    } catch (cause) {
      throw classify(cause, deadline.aborted, timeoutMs);
    }
  }

  /** Claude's exact input token count for this system prompt and user message. */
  async countTokens(input: CountTokensInput): Promise<number> {
    const client = this.requireClient();
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    try {
      const result = await client.messages.countTokens(
        {
          model: input.model,
          system: input.system,
          messages: [{ role: "user", content: input.user }],
        },
        { signal },
      );
      return result.input_tokens;
    } catch (cause) {
      throw classify(cause, deadline.aborted, this.timeoutMs);
    }
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const client = this.requireClient();

    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    try {
      const stream = client.messages.stream(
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
