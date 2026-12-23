import type { ErrorCode } from "./errors";

export type DistanceMetric = "cosine_similarity" | "cosine_distance" | "l2" | "inner_product";
export type AdapterKind =
  "in-memory" | "chroma" | "supabase" | "file-directory" | "remote-pipeline";
/** DistanceMetric is the only input normaliseScore() accepts; a fused ranking has no such mapping. */
export type ScoreMetric = DistanceMetric | "rank_fusion";
/** What decides which chunks are accepted: the inspector's threshold, or a remote packer's budget. */
export type SelectionRule = "threshold" | "budget";
/** "pipeline" is the order a budget-selecting pipeline packed the chunks in. */
export type ChunkOrdering = "score" | "document" | "reverse_score" | "pipeline";
export type LlmPassMode = "auto" | "always" | "never";
export type AttributionMethod = "substring" | "llm" | "none";
export type AttributionStatus = "complete" | "partial" | "skipped" | "failed";
export type PromptSectionKind = "system" | "chunks" | "chunk" | "query";

export interface AdapterConfig {
  id: string;
  kind: AdapterKind;
  options: Record<string, unknown>;
  /** Overrides the global embedding provider, e.g. "voyage:voyage-3.5". */
  embeddingProvider?: string;
}

/** One candidate list a retrieval pipeline reports, e.g. keyword or vector (ARCHITECTURE §18.5). */
export interface StageDescriptor {
  id: string;
  kind: "keyword" | "vector";
  label: string;
  metric: "bm25" | "cosine_similarity";
  /** SQLite's bm25() is negative: lower is a better match. */
  better: "higher" | "lower";
  limit: number;
}

export interface BudgetRange {
  unit: "tokens";
  default: number;
  min: number;
  max: number;
}

export interface AdapterCapabilities {
  nativeMetric: ScoreMetric;
  /** Can return below-threshold candidates. */
  supportsRejected: boolean;
  maxTopK: number;
  embeddingDimensions?: number;
  /** Who embeds the query. Absent means the inspector. */
  queryEmbedding?: "inspector" | "remote";
  /** Absent means threshold. */
  selection?: SelectionRule;
  budget?: BudgetRange;
  stages?: StageDescriptor[];
}

export type AdapterStatus = "unconnected" | "connecting" | "connected" | "error";

export interface AdapterSummary {
  id: string;
  kind: AdapterKind;
  name?: string;
  status: AdapterStatus;
  capabilities?: AdapterCapabilities;
  error?: string;
  /** For an adapter whose credential comes from the environment: whether it was found. */
  tokenSet?: boolean;
}

export interface SearchOptions {
  /** Accepted chunks to keep. */
  topK: number;
  /** Minimum normalised score (0..1) for a chunk to be accepted. */
  threshold: number;
  includeRejected: boolean;
  /** Over-fetch factor so rejected candidates are visible. Default 3. */
  candidateMultiplier?: number;
  /** Used only by adapters whose selection rule is "budget". */
  budgetTokens?: number;
}

/** Where a candidate stood in one stage's list, with that stage's own score, never rescaled. */
export interface StageHit {
  stage: string;
  rank: number;
  rawScore: number;
}

export type PackDropReason = "budget" | "duplicate" | "filtered" | "other";

export interface PackRule {
  /** greedy_stop drops everything after the first chunk that does not fit; greedy_skip continues. */
  strategy: "greedy_stop" | "greedy_skip";
  overheadTokens: number;
}

/** How a pipeline run arrived at a chunk and what the packer did with it (ARCHITECTURE §18.5). */
export interface ChunkProvenance {
  hits: StageHit[];
  fusion: {
    method: "rrf";
    base: number;
    boosts: { name: string; value: number }[];
    /** Equals RetrievedChunk.rawScore. */
    final: number;
    /** Equals RetrievedChunk.rank. */
    rank: number;
  };
  pack: {
    decision: "packed" | "dropped";
    /** The remote tokeniser's count. */
    tokens: number;
    /** 1-based position in the packed context. */
    order?: number;
    /** Tokens used up to and including this chunk. */
    runningTotal?: number;
    reason?: PackDropReason;
    /** The remote side's own word for the reason. */
    remoteReason?: string;
  };
}

/** A stage with the number of candidates it returned for the run. */
export interface ReportedStage extends StageDescriptor {
  returned: number;
}

/** What a remote retrieval pipeline reported about one run. Never holds its URL or host name. */
export interface RetrievalPipelineInfo {
  profile: string;
  apiVersion: string;
  indexVersion: string;
  queryEmbedding: "remote";
  embeddingModel?: string;
  stages: ReportedStage[];
  fusion: { method: "rrf"; k?: number; boosts: string[] };
  selection: "budget";
  budget: {
    unit: "tokens";
    requested: number;
    used: number;
    min: number;
    max: number;
    tokeniser?: string;
  };
  pack: PackRule;
  /** Whether the shared packer reproduced the remote packed set for this run (§18.8). */
  repack: "exact" | "approximate";
  score: { kind: "rank_fusion"; normalisation: "min_max"; min: number; max: number };
  timingsMs?: Record<string, number>;
}

export type EndpointClass = "loopback" | "private" | "public";

/** A token count that names where it came from (ARCHITECTURE §19.3). */
export interface TokenFigure {
  tokens: number;
  source: "estimate" | "claude-count" | "provider-tokeniser" | "remote-pipeline";
  exact: boolean;
}

export interface ProviderTimings {
  promptPerSecond?: number;
  predictedPerSecond?: number;
  promptMs?: number;
  predictedMs?: number;
  source: "llama.cpp-timings" | "none";
}

export interface GenerationInfo {
  providerId: string;
  endpointClass: EndpointClass;
  contextWindow?: { tokens: number; source: "props" | "config" };
  /** The whole prompt, counted by the provider's counter for headroom (§19.3). */
  promptTokens?: TokenFigure;
  timings?: ProviderTimings;
}

export interface RetrievedChunk {
  id: string;
  text: string;
  /** Normalised 0..1, 1 = most similar. */
  score: number;
  /** The vector store's native value. */
  rawScore: number;
  rawMetric: ScoreMetric;
  /** 1-based rank by score among all candidates. */
  rank: number;
  source: string;
  metadata: Record<string, unknown>;
  /** True when score < threshold, or when a budget-selecting pipeline dropped the chunk. */
  rejected: boolean;
  /** Present on every chunk of a pipeline run. */
  provenance?: ChunkProvenance;
}

export interface AttributionOptions {
  enabled: boolean;
  llmPass: LlmPassMode;
}

export interface QueryRequest {
  query: string;
  adapterId: string;
  topK?: number;
  threshold?: number;
  systemPromptTemplate?: string;
  model?: string;
  maxTokens?: number;
  chunkOrdering?: ChunkOrdering;
  attribution?: AttributionOptions;
  /** Token budget for a budget-selecting adapter; absent means the remote default. */
  budgetTokens?: number;
}

/** The exact parameters used for a run, with defaults filled in. */
export interface ResolvedQueryRequest {
  adapterId: string;
  topK: number;
  threshold: number;
  systemPromptTemplate: string;
  model: string;
  maxTokens: number;
  chunkOrdering: ChunkOrdering;
  attribution: AttributionOptions;
  /** The budget a budget-selecting adapter ran with, as the remote side echoed it. */
  budgetTokens?: number;
}

export interface PromptSection {
  kind: PromptSectionKind;
  /** Offsets into prompt.fullPrompt. */
  start: number;
  end: number;
  chunkId?: string;
  tokenEstimate: number;
}

export interface TokenBreakdown {
  system: number;
  chunks: number;
  query: number;
}

export interface PromptPayload {
  systemPrompt: string;
  chunksBlock: string;
  userQuery: string;
  /** Exact content of the single user message sent to Claude. */
  userMessage: string;
  /** Canonical rendering: "[SYSTEM]\n" + systemPrompt + "\n\n[USER]\n" + userMessage. */
  fullPrompt: string;
  sections: PromptSection[];
  tokenEstimate: number;
  tokenBreakdown: TokenBreakdown;
  /** Chunk ids in injection order. */
  includedChunkIds: string[];
  /** Counted prompt size with its source (schema version 2). */
  tokenCount?: TokenFigure;
}

export interface Attribution {
  sentence: string;
  sentenceIndex: number;
  /** Offsets into response.text. */
  start: number;
  end: number;
  chunkIndex: number | null;
  chunkId: string | null;
  method: AttributionMethod;
  confidence: number;
  matchedSpan?: string;
}

export interface StageError {
  code: ErrorCode;
  message: string;
  hint?: string;
}

export interface ResponsePayload {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
  attribution: Attribution[];
  attributionStatus: AttributionStatus;
  error?: StageError;
  /** Set when the run stopped after prompt construction by design (§12.8.4). */
  skipped?: { reason: "adapter_retrieval_only" | "provider_not_private" };
}

export interface InspectionMetadata {
  adapterName: string;
  adapterKind: AdapterKind;
  nativeMetric: ScoreMetric;
  searchDurationMs: number;
  generationDurationMs: number;
  attributionDurationMs: number;
  /** 10 buckets: [0,0.1), …, [0.9,1.0]. */
  scoreHistogram: number[];
  warnings: string[];
  /** Present for a run through a remote retrieval pipeline (schema version 2). */
  pipeline?: RetrievalPipelineInfo;
  /** The generation provider of the run (schema version 2); absent means Claude. */
  generation?: GenerationInfo;
}

export interface InspectionPayload {
  /** Written as "2"; "1" is still read (ARCHITECTURE §18.10). */
  schemaVersion: "1" | "2";
  id: string;
  createdAt: string;
  query: string;
  request: ResolvedQueryRequest;
  retrievedChunks: RetrievedChunk[];
  prompt: PromptPayload;
  response: ResponsePayload;
  metadata: InspectionMetadata;
}
