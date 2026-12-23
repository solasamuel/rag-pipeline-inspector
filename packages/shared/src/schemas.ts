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
export const CHUNK_ORDERINGS = ["score", "document", "reverse_score", "pipeline"] as const;
/** The one version of every file the inspector writes (ARCHITECTURE §18.10). */
export const SCHEMA_VERSION = "2" as const;
export const READABLE_SCHEMA_VERSIONS = ["1", "2"] as const;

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
  /** How many candidates the stage returns at most; 0 means declared but not in use. */
  limit: nonNegativeInt,
});

/** The stages that return candidates: a stage with limit 0 is declared but not in use. */
export const stagesInUse = <T extends { limit: number }>(stages: readonly T[]): T[] =>
  stages.filter((stage) => stage.limit > 0);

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

const finite = z.number();
const positiveInt = z.number().int().min(1);

export const StageHitSchema = z.object({
  stage: z.string().min(1),
  rank: positiveInt,
  rawScore: finite,
});

export const PACK_DROP_REASONS = ["budget", "duplicate", "filtered", "other"] as const;

export const PackRuleSchema = z.object({
  strategy: z.enum(["greedy_stop", "greedy_skip"]),
  overheadTokens: nonNegativeInt,
});

export const ChunkProvenanceSchema = z.object({
  hits: z.array(StageHitSchema).min(1),
  fusion: z.object({
    method: z.literal("rrf"),
    base: finite,
    boosts: z.array(z.object({ name: z.string(), value: finite })),
    final: finite,
    rank: positiveInt,
  }),
  pack: z.object({
    decision: z.enum(["packed", "dropped"]),
    tokens: nonNegativeInt,
    order: positiveInt.optional(),
    runningTotal: nonNegativeInt.optional(),
    reason: z.enum(PACK_DROP_REASONS).optional(),
    remoteReason: z.string().optional(),
  }),
});

export const RetrievalPipelineInfoSchema = z.object({
  profile: z.string().min(1),
  apiVersion: z.string(),
  indexVersion: z.string(),
  queryEmbedding: z.literal("remote"),
  embeddingModel: z.string().optional(),
  stages: z.array(StageDescriptorSchema.extend({ returned: nonNegativeInt })),
  fusion: z.object({
    method: z.literal("rrf"),
    k: z.number().optional(),
    boosts: z.array(z.string()),
  }),
  selection: z.literal("budget"),
  budget: z.object({
    unit: z.literal("tokens"),
    requested: positiveInt,
    used: nonNegativeInt,
    min: positiveInt,
    max: positiveInt,
    tokeniser: z.string().optional(),
  }),
  pack: PackRuleSchema,
  repack: z.enum(["exact", "approximate"]),
  score: z.object({
    kind: z.literal("rank_fusion"),
    normalisation: z.literal("min_max"),
    min: finite,
    max: finite,
  }),
  timingsMs: z.record(z.string(), z.number()).optional(),
});

export const TokenFigureSchema = z.object({
  tokens: nonNegativeInt,
  source: z.enum(["estimate", "claude-count", "provider-tokeniser", "remote-pipeline"]),
  exact: z.boolean(),
});

export const ENDPOINT_CLASSES = ["loopback", "private", "public"] as const;

export const GenerationInfoSchema = z.object({
  providerId: z.string().min(1),
  endpointClass: z.enum(ENDPOINT_CLASSES),
  contextWindow: z.object({ tokens: positiveInt, source: z.enum(["props", "config"]) }).optional(),
  promptTokens: TokenFigureSchema.optional(),
  timings: z
    .object({
      promptPerSecond: z.number().optional(),
      predictedPerSecond: z.number().optional(),
      promptMs: z.number().optional(),
      predictedMs: z.number().optional(),
      source: z.enum(["llama.cpp-timings", "none"]),
    })
    .optional(),
});

export const RetrievedChunkSchema = z.object({
  id: z.string(),
  text: z.string(),
  score: unitInterval,
  rawScore: z.number(),
  rawMetric: z.enum(SCORE_METRICS),
  rank: z.number().int().min(1),
  source: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  rejected: z.boolean(),
  provenance: ChunkProvenanceSchema.optional(),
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
  tokenCount: TokenFigureSchema.optional(),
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
  skipped: z
    .object({ reason: z.enum(["adapter_retrieval_only", "provider_not_private"]) })
    .optional(),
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
  pipeline: RetrievalPipelineInfoSchema.optional(),
  generation: GenerationInfoSchema.optional(),
});

const PayloadShape = z.object({
  schemaVersion: z.enum(READABLE_SCHEMA_VERSIONS),
  id: z.string(),
  createdAt: z.string(),
  query: z.string(),
  request: ResolvedQueryRequestSchema,
  retrievedChunks: z.array(RetrievedChunkSchema),
  prompt: PromptPayloadSchema,
  response: ResponsePayloadSchema,
  metadata: InspectionMetadataSchema,
});

type Payload = z.infer<typeof PayloadShape>;
type Issue = (path: PropertyKey[], message: string) => void;

/** Version 2 is version 1 plus optional members; a file marked "1" may hold none of them. */
function checkVersion1(payload: Payload, issue: Issue) {
  const needs2 = (path: PropertyKey[], what: string) =>
    issue(path, `${what} requires schemaVersion "2"`);
  const { request, prompt, response, metadata, retrievedChunks } = payload;
  if (request.budgetTokens !== undefined) needs2(["request", "budgetTokens"], "A budget");
  if (request.chunkOrdering === "pipeline")
    needs2(["request", "chunkOrdering"], "Pipeline ordering");
  if (prompt.tokenCount) needs2(["prompt", "tokenCount"], "A token figure");
  if (response.skipped) needs2(["response", "skipped"], "A skipped response");
  if (metadata.pipeline) needs2(["metadata", "pipeline"], "Pipeline data");
  if (metadata.generation) needs2(["metadata", "generation"], "Provider data");
  if (metadata.nativeMetric === "rank_fusion")
    needs2(["metadata", "nativeMetric"], "A rank fusion metric");
  if (metadata.adapterKind === "remote-pipeline")
    needs2(["metadata", "adapterKind"], "A remote pipeline adapter");
  retrievedChunks.forEach((chunk, i) => {
    if (chunk.provenance) needs2(["retrievedChunks", i, "provenance"], "Chunk provenance");
    if (chunk.rawMetric === "rank_fusion")
      needs2(["retrievedChunks", i, "rawMetric"], "A rank fusion metric");
  });
}

/** Invariants 3′, 4′ and 8 of a budget-selecting run (ARCHITECTURE §18.5). */
function checkPipelineRun(payload: Payload, issue: Issue) {
  const pipeline = payload.metadata.pipeline!;
  const at = (i: number, ...rest: PropertyKey[]) => ["retrievedChunks", i, ...rest];
  if (payload.metadata.nativeMetric !== "rank_fusion") {
    issue(["metadata", "nativeMetric"], "A pipeline run's metric is rank_fusion");
  }
  const packed: { index: number; order: number; tokens: number; runningTotal: number }[] = [];
  payload.retrievedChunks.forEach((chunk, i) => {
    const { provenance } = chunk;
    if (chunk.rawMetric !== "rank_fusion") {
      issue(at(i, "rawMetric"), "Every chunk of a pipeline run has the metric rank_fusion");
    }
    if (!provenance) {
      issue(at(i, "provenance"), "Required on every chunk when metadata.pipeline is present");
      return;
    }
    const { fusion, pack } = provenance;
    if (chunk.rejected !== (pack.decision === "dropped")) {
      issue(at(i, "rejected"), "rejected must be true exactly when the packer dropped the chunk");
    }
    if (fusion.final !== chunk.rawScore) {
      issue(at(i, "provenance", "fusion", "final"), "Must equal rawScore");
    }
    if (fusion.rank !== chunk.rank) {
      issue(at(i, "provenance", "fusion", "rank"), "Must equal rank");
    }
    if (pack.decision === "packed") {
      if (pack.order === undefined) {
        issue(at(i, "provenance", "pack", "order"), "Required for a packed chunk");
      } else if (pack.runningTotal === undefined) {
        issue(at(i, "provenance", "pack", "runningTotal"), "Required for a packed chunk");
      } else {
        packed.push({
          index: i,
          order: pack.order,
          tokens: pack.tokens,
          runningTotal: pack.runningTotal,
        });
      }
    }
  });
  packed.sort((a, b) => a.order - b.order);
  let previous = 0;
  let total = 0;
  let located = false;
  packed.forEach((entry, position) => {
    if (entry.order !== position + 1) {
      issue(at(entry.index, "provenance", "pack", "order"), "Packed chunks are numbered 1..m");
    }
    if (entry.runningTotal < previous) {
      issue(
        at(entry.index, "provenance", "pack", "runningTotal"),
        "Must not decrease along the pack order",
      );
    }
    total += entry.tokens;
    // When the totals disagree, the first chunk whose own step does not add up is the one to name.
    const step = entry.runningTotal - previous;
    if (!located && step !== entry.tokens && step !== entry.tokens + pipeline.pack.overheadTokens) {
      located = true;
      if (totalOf(packed) > pipeline.budget.used) {
        issue(
          at(entry.index, "provenance", "pack", "tokens"),
          "Tokens of the packed chunks must not exceed pipeline.budget.used",
        );
      }
    }
    previous = entry.runningTotal;
  });
  // `used` is the remote side's figure and may include per-chunk overhead; it can never be less
  // than the tokens of the chunks it packed.
  if (total > pipeline.budget.used && !located) {
    issue(
      ["metadata", "pipeline", "budget", "used"],
      "Must be at least the tokens of the packed chunks",
    );
  }
}

const totalOf = (packed: { tokens: number }[]) => packed.reduce((sum, p) => sum + p.tokens, 0);

export const InspectionPayloadSchema = PayloadShape.superRefine((payload, ctx) => {
  const issue: Issue = (path, message) => ctx.addIssue({ code: "custom", path, message });
  if (payload.schemaVersion === "1") checkVersion1(payload, issue);
  else if (payload.metadata.pipeline) checkPipelineRun(payload, issue);
});
