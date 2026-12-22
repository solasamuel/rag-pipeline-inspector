import type {
  AdapterCapabilities,
  AdapterConfig,
  AdapterKind,
  RetrievedChunk,
  SearchOptions,
} from "@rpi/shared";

export type { AdapterCapabilities };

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
