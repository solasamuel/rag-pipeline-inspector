import { z } from "zod";
import { ERROR_CODES } from "./errors";

export const DISTANCE_METRICS = [
  "cosine_similarity",
  "cosine_distance",
  "l2",
  "inner_product",
] as const;
export const ADAPTER_KINDS = [
  "in-memory",
  "chroma",
  "supabase",
  "file-directory",
  "remote-pipeline",
] as const;
export const SCORE_METRICS = [...DISTANCE_METRICS, "rank_fusion"] as const;
export const CHUNK_ORDERINGS = ["score", "document", "reverse_score"] as const;

export const LIMITS = {
  queryMaxChars: 4000,
  templateMaxChars: 20_000,
  topKMax: 50,
  maxTokensMax: 8192,
  budgetTokensMax: 32_000,
} as const;

const unitInterval = z.number().min(0).max(1);
const nonNegativeInt = z.number().int().min(0);

export const AdapterConfigSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(ADAPTER_KINDS),
  options: z.record(z.string(), z.unknown()),
  embeddingProvider: z.string().min(1).optional(),
});

const budgetTokens = z.number().int().min(1).max(LIMITS.budgetTokensMax);

export const StageDescriptorSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["keyword", "vector"]),
  label: z.string(),
  metric: z.enum(["bm25", "cosine_similarity"]),
  better: z.enum(["higher", "lower"]),
  limit: z.number().int().min(1),
});

export const BudgetRangeSchema = z
  .object({
    unit: z.literal("tokens"),
    default: budgetTokens,
    min: budgetTokens,
    max: budgetTokens,
  })
  .refine((b) => b.min <= b.default && b.default <= b.max, {
    message: "budget must satisfy min ≤ default ≤ max",
  });

export const AdapterCapabilitiesSchema = z.object({
  nativeMetric: z.enum(SCORE_METRICS),
  supportsRejected: z.boolean(),
  maxTopK: z.number().int().min(1),
  embeddingDimensions: z.number().int().min(1).optional(),
  queryEmbedding: z.enum(["inspector", "remote"]).optional(),
  selection: z.enum(["threshold", "budget"]).optional(),
  budget: BudgetRangeSchema.optional(),
  stages: z.array(StageDescriptorSchema).optional(),
});

export const SearchOptionsSchema = z.object({
  topK: z.number().int().min(1).max(LIMITS.topKMax),
  threshold: unitInterval,
  includeRejected: z.boolean(),
  candidateMultiplier: z.number().int().min(1).max(10).optional(),
  budgetTokens: budgetTokens.optional(),
});

export const RetrievedChunkSchema = z.object({
  id: z.string(),
  text: z.string(),
  score: unitInterval,
  rawScore: z.number(),
  rawMetric: z.enum(DISTANCE_METRICS),
  rank: z.number().int().min(1),
  source: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  rejected: z.boolean(),
});

export const AttributionOptionsSchema = z.object({
  enabled: z.boolean(),
  llmPass: z.enum(["auto", "always", "never"]),
});

export const QueryRequestSchema = z.object({
  query: z.string().trim().min(1).max(LIMITS.queryMaxChars),
  adapterId: z.string().min(1),
  topK: z.number().int().min(1).max(LIMITS.topKMax).optional(),
  threshold: unitInterval.optional(),
  systemPromptTemplate: z.string().max(LIMITS.templateMaxChars).optional(),
  model: z.string().min(1).optional(),
  maxTokens: z.number().int().min(1).max(LIMITS.maxTokensMax).optional(),
  chunkOrdering: z.enum(CHUNK_ORDERINGS).optional(),
  attribution: AttributionOptionsSchema.optional(),
  budgetTokens: budgetTokens.optional(),
});

export const ResolvedQueryRequestSchema = z.object({
  adapterId: z.string(),
  topK: z.number().int(),
  threshold: unitInterval,
  systemPromptTemplate: z.string(),
  model: z.string(),
  maxTokens: z.number().int(),
  chunkOrdering: z.enum(CHUNK_ORDERINGS),
  attribution: AttributionOptionsSchema,
  budgetTokens: budgetTokens.optional(),
});

export const PromptSectionSchema = z.object({
  kind: z.enum(["system", "chunks", "chunk", "query"]),
  start: nonNegativeInt,
  end: nonNegativeInt,
  chunkId: z.string().optional(),
  tokenEstimate: nonNegativeInt,
});

export const PromptPayloadSchema = z.object({
  systemPrompt: z.string(),
  chunksBlock: z.string(),
  userQuery: z.string(),
  userMessage: z.string(),
  fullPrompt: z.string(),
  sections: z.array(PromptSectionSchema),
  tokenEstimate: nonNegativeInt,
  tokenBreakdown: z.object({
    system: nonNegativeInt,
    chunks: nonNegativeInt,
    query: nonNegativeInt,
  }),
  includedChunkIds: z.array(z.string()),
});

export const AttributionSchema = z.object({
  sentence: z.string(),
  sentenceIndex: nonNegativeInt,
  start: nonNegativeInt,
  end: nonNegativeInt,
  chunkIndex: nonNegativeInt.nullable(),
  chunkId: z.string().nullable(),
  method: z.enum(["substring", "llm", "none"]),
  confidence: unitInterval,
  matchedSpan: z.string().optional(),
});

export const StageErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  hint: z.string().optional(),
});

export const ResponsePayloadSchema = z.object({
  text: z.string(),
  model: z.string(),
  inputTokens: nonNegativeInt,
  outputTokens: nonNegativeInt,
  stopReason: z.string().nullable(),
  attribution: z.array(AttributionSchema),
  attributionStatus: z.enum(["complete", "partial", "skipped", "failed"]),
  error: StageErrorSchema.optional(),
});

export const InspectionMetadataSchema = z.object({
  adapterName: z.string(),
  adapterKind: z.enum(ADAPTER_KINDS),
  nativeMetric: z.enum(SCORE_METRICS),
  searchDurationMs: z.number().min(0),
  generationDurationMs: z.number().min(0),
  attributionDurationMs: z.number().min(0),
  scoreHistogram: z.array(nonNegativeInt).length(10),
  warnings: z.array(z.string()),
});

export const InspectionPayloadSchema = z.object({
  schemaVersion: z.literal("1"),
  id: z.string(),
  createdAt: z.string(),
  query: z.string(),
  request: ResolvedQueryRequestSchema,
  retrievedChunks: z.array(RetrievedChunkSchema),
  prompt: PromptPayloadSchema,
  response: ResponsePayloadSchema,
  metadata: InspectionMetadataSchema,
});
