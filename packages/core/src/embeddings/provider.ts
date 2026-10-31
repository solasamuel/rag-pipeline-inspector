export type EmbeddingKind = "query" | "document";

export interface EmbeddingProvider {
  /** e.g. "voyage:voyage-3.5"; part of the embedding cache key. */
  readonly id: string;
  readonly dimensions: number;
  /** Returns one vector per input text, in input order. */
  embed(texts: string[], kind: EmbeddingKind): Promise<number[][]>;
}
