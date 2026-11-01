import type {
  AdapterConfig,
  AdapterKind,
  DistanceMetric,
  RetrievedChunk,
  SearchOptions,
} from "@rpi/shared";

export interface AdapterCapabilities {
  nativeMetric: DistanceMetric;
  /** Can return below-threshold candidates. */
  supportsRejected: boolean;
  maxTopK: number;
  embeddingDimensions?: number;
}

export interface SearchContext {
  /** Surfaces a non-fatal problem in the payload's warnings (deduplicated per run). */
  warn: (message: string) => void;
  signal?: AbortSignal;
}

export interface VectorStoreAdapter {
  readonly name: string;
  readonly kind: AdapterKind;
  /** Parse config and test connectivity. Idempotent. */
  connect(config: AdapterConfig): Promise<void>;
  search(query: string, options: SearchOptions, context?: SearchContext): Promise<RetrievedChunk[]>;
  capabilities(): AdapterCapabilities;
  dispose?(): Promise<void>;
}

export const DEFAULT_CANDIDATE_MULTIPLIER = 3;
