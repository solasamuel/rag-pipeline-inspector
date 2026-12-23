import type { EndpointClass, TokenFigure } from "@rpi/shared";
import type { GenerateInput, GenerateResult, ToolCallInput } from "./claude-client";

/** "claude:claude-sonnet-5-5", "openai-chat:qwen3.5-4b" (ARCHITECTURE §19.1). */
export type GenerationProviderId = string;

/** Counts a whole prompt for context headroom (§19.3). */
export interface TokenCounter {
  readonly source: TokenFigure["source"];
  count(input: {
    system: string;
    user: string;
    model: string;
    signal?: AbortSignal;
    traceId?: string;
  }): Promise<TokenFigure>;
}

export type StructuredCallInput = ToolCallInput;

/** One structured answer for attribution pass 2 (§19.4). */
export interface StructuredCaller {
  readonly kind: "anthropic-tool" | "openai-json-schema";
  call(input: StructuredCallInput): Promise<{ output: unknown; stopReason: string | null }>;
}

/** What the pipeline needs from a generator: Claude or an OpenAI-compatible server (§19.1). */
export interface GenerationProvider {
  readonly id: GenerationProviderId;
  readonly configured: boolean;
  readonly endpointClass: EndpointClass;
  readonly tokenCounter?: TokenCounter;
  readonly structured?: StructuredCaller;
  /** The model's context window when the provider can tell (§19.3). */
  contextWindow?(options?: {
    signal?: AbortSignal;
    traceId?: string;
  }): Promise<ContextWindow | undefined>;
  generate(input: GenerateInput): Promise<GenerateResult>;
}

export interface ContextWindow {
  tokens: number;
  source: "props" | "config";
}

/** The model part of a provider id: "claude:claude-sonnet-5-5" → "claude-sonnet-5-5". */
export function modelOfProviderId(id: string, kind: string): string {
  return id.startsWith(`${kind}:`) ? id.slice(kind.length + 1) : id;
}
