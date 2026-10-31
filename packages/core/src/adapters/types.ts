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

export interface VectorStoreAdapter {
  readonly name: string;
  readonly kind: AdapterKind;
  /** Parse config and test connectivity. Idempotent. */
  connect(config: AdapterConfig): Promise<void>;
  search(query: string, options: SearchOptions): Promise<RetrievedChunk[]>;
  capabilities(): AdapterCapabilities;
  dispose?(): Promise<void>;
}

export const DEFAULT_CANDIDATE_MULTIPLIER = 3;
