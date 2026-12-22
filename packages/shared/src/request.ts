import { DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "./prompt-builder";
import type {
  AttributionOptions,
  ChunkOrdering,
  QueryRequest,
  ResolvedQueryRequest,
} from "./types";

export const QUERY_DEFAULTS = {
  topK: 5,
  threshold: 0.7,
  systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  chunkOrdering: "score" as ChunkOrdering,
  attribution: { enabled: true, llmPass: "auto" } as AttributionOptions,
};

/** Fills request defaults; the result is echoed as payload.request so drift can be detected. */
export function resolveQueryRequest(
  request: QueryRequest,
  serverDefaults: { model: string; maxTokens: number },
): ResolvedQueryRequest {
  return {
    adapterId: request.adapterId,
    topK: request.topK ?? QUERY_DEFAULTS.topK,
    threshold: request.threshold ?? QUERY_DEFAULTS.threshold,
    systemPromptTemplate: request.systemPromptTemplate ?? QUERY_DEFAULTS.systemPromptTemplate,
    model: request.model ?? serverDefaults.model,
    maxTokens: request.maxTokens ?? serverDefaults.maxTokens,
    chunkOrdering: request.chunkOrdering ?? QUERY_DEFAULTS.chunkOrdering,
    attribution: request.attribution ?? { ...QUERY_DEFAULTS.attribution },
    ...(request.budgetTokens !== undefined ? { budgetTokens: request.budgetTokens } : {}),
  };
}
