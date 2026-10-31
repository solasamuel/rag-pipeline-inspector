import { describe, expect, it } from "vitest";
import { partitionCandidates } from "../src/partition";
import type { ScoredCandidate } from "../src/partition";

const candidate = (id: string, score: number): ScoredCandidate => ({
  id,
  text: id,
  source: `${id}.md`,
  metadata: {},
  score,
  rawScore: score,
  rawMetric: "cosine_similarity",
});

const pool = [candidate("c", 0.5), candidate("a", 0.9), candidate("d", 0.3), candidate("b", 0.7)];

describe("partitionCandidates (TK-03.01.03)", () => {
  it("sorts by score, ranks 1..n and flags rejected below threshold", () => {
    const result = partitionCandidates(pool, { topK: 5, threshold: 0.6, includeRejected: true });
    expect(result.map((c) => [c.id, c.rank, c.rejected])).toEqual([
      ["a", 1, false],
      ["b", 2, false],
      ["c", 3, true],
      ["d", 4, true],
    ]);
  });

  it("accepts a score exactly at the threshold", () => {
    const result = partitionCandidates(pool, { topK: 5, threshold: 0.7, includeRejected: true });
    expect(result.find((c) => c.id === "b")?.rejected).toBe(false);
  });

  it("caps accepted chunks at topK and drops (does not reject) the overflow", () => {
    const result = partitionCandidates(pool, { topK: 1, threshold: 0.6, includeRejected: true });
    expect(result.map((c) => c.id)).toEqual(["a", "c", "d"]);
    expect(result.map((c) => c.rank)).toEqual([1, 2, 3]);
  });

  it("omits rejected chunks when includeRejected is false", () => {
    const result = partitionCandidates(pool, { topK: 5, threshold: 0.6, includeRejected: false });
    expect(result.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("keeps input order for equal scores (stable)", () => {
    const ties = [candidate("x", 0.5), candidate("y", 0.5)];
    expect(
      partitionCandidates(ties, { topK: 5, threshold: 0, includeRejected: true }).map((c) => c.id),
    ).toEqual(["x", "y"]);
  });
});
