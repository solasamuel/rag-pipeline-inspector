import { dot, l2Norm } from "../vector";

export interface IndexedChunk {
  id: string;
  text: string;
  source: string;
  metadata: Record<string, unknown>;
  embedding: number[];
}

/** Exact cosine search over in-memory vectors. O(n·d); fine up to ~50k chunks. */
export class BruteForceIndex {
  readonly dimensions: number;
  private readonly norms: number[];

  constructor(private readonly chunks: readonly IndexedChunk[]) {
    this.dimensions = chunks[0]?.embedding.length ?? 0;
    this.norms = chunks.map((c) => l2Norm(c.embedding));
  }

  get size() {
    return this.chunks.length;
  }

  /** Top `limit` chunks by cosine similarity (in [-1, 1]). */
  search(query: readonly number[], limit: number): { chunk: IndexedChunk; similarity: number }[] {
    const queryNorm = l2Norm(query);
    return this.chunks
      .map((chunk, i) => ({
        chunk,
        similarity:
          queryNorm === 0 ? 0 : dot(query, chunk.embedding) / (queryNorm * this.norms[i]!),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }
}
