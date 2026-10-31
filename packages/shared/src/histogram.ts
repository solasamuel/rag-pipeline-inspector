/** Counts scores into `buckets` equal ranges over [0, 1]; a score of 1.0 lands in the last bucket. */
export function buildHistogram(scores: readonly number[], buckets = 10): number[] {
  const counts = new Array<number>(buckets).fill(0);
  for (const score of scores) {
    const clamped = Math.min(1, Math.max(0, score));
    // The epsilon keeps values like 0.3 (0.30000000000000004 * 10) out of the bucket below.
    const index = Math.min(buckets - 1, Math.floor(clamped * buckets + 1e-9));
    counts[index]!++;
  }
  return counts;
}
