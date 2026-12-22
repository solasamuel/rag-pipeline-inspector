import type { ChunkOrdering, RetrievedChunk } from "./types";

const ordinalOf = (chunk: RetrievedChunk) => {
  const ordinal = chunk.metadata.ordinal;
  return typeof ordinal === "number" ? ordinal : Number.POSITIVE_INFINITY;
};

/** Orders accepted chunks for injection into the prompt. Returns a new array. */
export function orderChunks<T extends RetrievedChunk>(
  chunks: readonly T[],
  ordering: ChunkOrdering,
): T[] {
  const byScore = [...chunks].sort((a, b) => b.score - a.score);
  switch (ordering) {
    case "score":
      return byScore;
    case "pipeline":
      // Stable: chunks without a pack position keep their score order, after the packed ones.
      return byScore.sort(
        (a, b) =>
          (a.provenance?.pack.order ?? Number.POSITIVE_INFINITY) -
          (b.provenance?.pack.order ?? Number.POSITIVE_INFINITY),
      );
    case "reverse_score":
      return byScore.reverse();
    case "document":
      return [...chunks].sort(
        (a, b) =>
          (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) ||
          ordinalOf(a) - ordinalOf(b) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }
}
