import type {
  AdapterCapabilities,
  AdapterConfig,
  AdapterKind,
  RetrievalPipelineInfo,
  RetrievedChunk,
  SearchOptions,
} from "@rpi/shared";

export type { AdapterCapabilities };

export interface SearchContext {
  /** Surfaces a non-fatal problem in the payload's warnings (deduplicated per run). */
  warn: (message: string) => void;
  signal?: AbortSignal;
  /** How a retrieval pipeline reports what it did for this run; same pattern as warn. */
  reportPipeline?: (info: RetrievalPipelineInfo) => void;
  /** The run's id, sent as the trace header by an adapter that has one (§12.8.5). */
  traceId?: string;
}

/** Where a run's chunks may go for generation (ARCHITECTURE §12.8.4). */
export type ContentEgressRule = "private" | "skip" | "any";

export interface VectorStoreAdapter {
  readonly name: string;
  readonly kind: AdapterKind;
  /** Parse config and test connectivity. Idempotent. */
  connect(config: AdapterConfig): Promise<void>;
  search(query: string, options: SearchOptions, context?: SearchContext): Promise<RetrievedChunk[]>;
  capabilities(): AdapterCapabilities;
  /** Set by an adapter whose chunks must not reach every provider; absent means any. */
  readonly contentEgress?: ContentEgressRule;
  dispose?(): Promise<void>;
}

export const DEFAULT_CANDIDATE_MULTIPLIER = 3;
