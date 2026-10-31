import type { RetrievedChunk, SearchOptions } from "./types";

export type ScoredCandidate = Omit<RetrievedChunk, "rank" | "rejected">;

/**
 * Turns scored candidates into the adapter result contract (ARCHITECTURE §6.1):
 * sorted by score, ranked 1..n, `rejected` iff score < threshold, at most `topK` accepted.
 * Accepted candidates beyond topK are dropped, not rejected. Shared with the UI threshold slider.
 */
export function partitionCandidates(
  candidates: readonly ScoredCandidate[],
  { topK, threshold, includeRejected }: SearchOptions,
): RetrievedChunk[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const results: RetrievedChunk[] = [];
  let accepted = 0;
  for (const candidate of sorted) {
    const rejected = candidate.score < threshold;
    if (!rejected) {
      if (accepted >= topK) continue;
      accepted++;
    } else if (!includeRejected) {
      continue;
    }
    results.push({ ...candidate, rank: results.length + 1, rejected });
  }
  return results;
}
