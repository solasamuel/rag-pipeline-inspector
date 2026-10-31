import type { ErrorCode } from "./errors";

export type DistanceMetric = "cosine_similarity" | "cosine_distance" | "l2" | "inner_product";
export type AdapterKind = "in-memory" | "chroma" | "supabase" | "file-directory";
export type ChunkOrdering = "score" | "document" | "reverse_score";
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

export interface AdapterCapabilities {
  nativeMetric: DistanceMetric;
  /** Can return below-threshold candidates. */
  supportsRejected: boolean;
  maxTopK: number;
  embeddingDimensions?: number;
}

export type AdapterStatus = "unconnected" | "connecting" | "connected" | "error";

export interface AdapterSummary {
  id: string;
  kind: AdapterKind;
  name?: string;
  status: AdapterStatus;
  capabilities?: AdapterCapabilities;
  error?: string;
}

export interface SearchOptions {
  /** Accepted chunks to keep. */
  topK: number;
  /** Minimum normalised score (0..1) for a chunk to be accepted. */
  threshold: number;
  includeRejected: boolean;
  /** Over-fetch factor so rejected candidates are visible. Default 3. */
  candidateMultiplier?: number;
}

export interface RetrievedChunk {
  id: string;
  text: string;
  /** Normalised 0..1, 1 = most similar. */
  score: number;
  /** The vector store's native value. */
  rawScore: number;
  rawMetric: DistanceMetric;
  /** 1-based rank by score among all candidates. */
  rank: number;
  source: string;
  metadata: Record<string, unknown>;
  /** True when score < threshold. */
  rejected: boolean;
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
}

export interface InspectionMetadata {
  adapterName: string;
  adapterKind: AdapterKind;
  nativeMetric: DistanceMetric;
  searchDurationMs: number;
  generationDurationMs: number;
  attributionDurationMs: number;
  /** 10 buckets: [0,0.1), …, [0.9,1.0]. */
  scoreHistogram: number[];
  warnings: string[];
}

export interface InspectionPayload {
  schemaVersion: "1";
  id: string;
  createdAt: string;
  query: string;
  request: ResolvedQueryRequest;
  retrievedChunks: RetrievedChunk[];
  prompt: PromptPayload;
  response: ResponsePayload;
  metadata: InspectionMetadata;
}
