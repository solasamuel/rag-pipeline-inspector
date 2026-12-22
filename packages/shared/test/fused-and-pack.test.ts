import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makePipelineChunks } from "../../testing/src/pipeline-payload";
import {
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  buildPrompt,
  createWarningCollector,
  normaliseFused,
  packToBudget,
  repackConformance,
} from "../src";
import type { PackRule, RetrievedChunk } from "../src";

describe("TC-RMT-010 normaliseFused maps final fused scores by min–max within the run", () => {
  it("spreads the candidates over [0, 1] and reports the range", () => {
    const { scores, min, max } = normaliseFused([0.0328, 0.029, 0.0164, 0.0125]);
    expect(scores[0]).toBe(1);
    expect(scores[1]).toBeCloseTo(0.8128, 4);
    expect(scores[2]).toBeCloseTo(0.1921, 4);
    expect(scores[3]).toBe(0);
    expect({ min, max }).toEqual({ min: 0.0125, max: 0.0328 });
  });

  it("maps a single candidate, and equal candidates, to 1", () => {
    expect(normaliseFused([0.02])).toEqual({ scores: [1], min: 0.02, max: 0.02 });
    expect(normaliseFused([0.02, 0.02, 0.02]).scores).toEqual([1, 1, 1]);
  });

  it("maps a non-finite final to 0 with one warning and leaves it out of the range", () => {
    const collector = createWarningCollector();
    const result = normaliseFused([0.03, Number.NaN, 0.01, Number.POSITIVE_INFINITY], {
      onWarning: collector.warn,
    });
    expect(result).toEqual({ scores: [1, 0, 0, 0], min: 0.01, max: 0.03 });
    expect(collector.warnings).toHaveLength(1);
    expect(collector.warnings[0]).toMatch(/non-finite fused score/);
  });

  it("returns an empty result with a zero range for no candidates", () => {
    expect(normaliseFused([])).toEqual({ scores: [], min: 0, max: 0 });
  });
});

describe("TC-RMT-011 normaliseFused range, order and tie preservation (property)", () => {
  // Fused scores a pipeline can return: finite, possibly negative, often duplicated, and never
  // closer together than the precision of the subtraction (1e-7 against a range of at most 0.2).
  const fused = fc.array(
    fc.integer({ min: -1_000_000, max: 1_000_000 }).map((n) => n / 1e7),
    { minLength: 1, maxLength: 60 },
  );

  it("every score is finite and in [0, 1]; order and ties are preserved; the ends are 1 and 0", () => {
    fc.assert(
      fc.property(fused, (finals) => {
        const { scores, min, max } = normaliseFused(finals);
        expect(scores).toHaveLength(finals.length);
        for (const s of scores) {
          expect(Number.isFinite(s)).toBe(true);
          expect(s).toBeGreaterThanOrEqual(0);
          expect(s).toBeLessThanOrEqual(1);
        }
        for (let i = 0; i < finals.length; i++) {
          for (let j = 0; j < finals.length; j++) {
            if (finals[i]! > finals[j]!) expect(scores[i]!).toBeGreaterThan(scores[j]!);
            if (finals[i] === finals[j]) expect(scores[i]).toBe(scores[j]);
          }
        }
        if (max > min) {
          expect(scores[finals.indexOf(max)]).toBe(1);
          expect(scores[finals.indexOf(min)]).toBe(0);
        }
      }),
    );
  });

  it("for any finite doubles the result stays in range and never inverts an order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ noNaN: true, noDefaultInfinity: true }), { maxLength: 40 }),
        (finals) => {
          const { scores } = normaliseFused(finals);
          scores.forEach((s, i) => {
            expect(s >= 0 && s <= 1).toBe(true);
            scores.forEach((t, j) => {
              if (finals[i]! > finals[j]!) expect(s).toBeGreaterThanOrEqual(t);
            });
          });
        },
      ),
    );
  });
});

describe("TC-RMT-012 includeScoresInPrompt names a fused score for what it is", () => {
  it("writes 'fused' for rank_fusion chunks and 'score' for the rest", () => {
    const [first] = makePipelineChunks();
    const built = buildPrompt({
      template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunks: [first!, { ...first!, id: "v", rawMetric: "cosine_similarity", score: 0.5 }],
      query: "q",
      includeScoresInPrompt: true,
    });
    expect(built.chunksBlock).toContain("[Source: notes/flat-fields.md] (chunk 1, fused 1.00)");
    expect(built.chunksBlock).toContain("[Source: notes/flat-fields.md] (chunk 2, score 0.50)");
  });
});

/** Candidates in fused rank order with the given token counts, all undecided budget drops. */
function candidates(tokens: number[]): RetrievedChunk[] {
  return tokens.map((count, i) => ({
    id: `k${i + 1}`,
    text: `chunk ${i + 1}`,
    score: 1 - i / Math.max(1, tokens.length - 1),
    rawScore: 0.03 - i * 0.001,
    rawMetric: "rank_fusion",
    rank: i + 1,
    source: `notes/k${i + 1}.md`,
    metadata: {},
    rejected: true,
    provenance: {
      hits: [{ stage: "vector", rank: i + 1, rawScore: 0.7 }],
      fusion: {
        method: "rrf",
        base: 0.03 - i * 0.001,
        boosts: [],
        final: 0.03 - i * 0.001,
        rank: i + 1,
      },
      pack: { decision: "dropped", tokens: count, reason: "budget", remoteReason: "budget" },
    },
  }));
}

const packedOf = (chunks: RetrievedChunk[]) =>
  chunks
    .filter((c) => c.provenance!.pack.decision === "packed")
    .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);
const totals = (chunks: RetrievedChunk[]) =>
  packedOf(chunks).map((c) => c.provenance!.pack.runningTotal);
const ids = (chunks: RetrievedChunk[]) => packedOf(chunks).map((c) => c.id);
const skip = (overheadTokens = 0): PackRule => ({ strategy: "greedy_skip", overheadTokens });
const stop = (overheadTokens = 0): PackRule => ({ strategy: "greedy_stop", overheadTokens });

describe("TC-RMT-013 packToBudget packs by fused rank under both strategies", () => {
  const four = () => candidates([180, 150, 310, 140]);

  it("greedy_skip skips the chunk that does not fit and continues", () => {
    const result = packToBudget(four(), 600, skip());
    expect(ids(result)).toEqual(["k1", "k2", "k4"]);
    expect(totals(result)).toEqual([180, 330, 470]);
    expect(result[2]).toMatchObject({
      rejected: true,
      provenance: { pack: { decision: "dropped", tokens: 310, reason: "budget" } },
    });
    expect(result[2]!.provenance!.pack).not.toHaveProperty("order");
    expect(result.map((c) => c.rejected)).toEqual([false, false, true, false]);
  });

  it("greedy_stop drops everything after the first chunk that does not fit", () => {
    const result = packToBudget(four(), 600, stop());
    expect(ids(result)).toEqual(["k1", "k2"]);
    expect(result.slice(2).map((c) => c.provenance!.pack.reason)).toEqual(["budget", "budget"]);
  });

  it("counts per-chunk overhead against the budget and in the running total", () => {
    const result = packToBudget(four(), 600, skip(10));
    expect(ids(result)).toEqual(["k1", "k2", "k4"]);
    expect(totals(result)).toEqual([190, 350, 500]);
    expect(packedOf(result).map((c) => c.provenance!.pack.tokens)).toEqual([180, 150, 140]);
  });

  it("an exact fit is packed; a budget smaller than every chunk packs nothing", () => {
    expect(ids(packToBudget(four(), 330, skip()))).toEqual(["k1", "k2"]);
    const none = packToBudget(four(), 100, skip());
    expect(ids(none)).toEqual([]);
    expect(none.every((c) => c.rejected && c.provenance!.pack.reason === "budget")).toBe(true);
  });

  it("a chunk the remote side dropped for another reason stays dropped at every budget", () => {
    const input = four();
    input[1]!.provenance!.pack = {
      decision: "dropped",
      tokens: 150,
      reason: "duplicate",
      remoteReason: "near-duplicate of k1",
    };
    const result = packToBudget(input, 10_000, skip());
    expect(ids(result)).toEqual(["k1", "k3", "k4"]);
    expect(result[1]!.provenance!.pack).toEqual(input[1]!.provenance!.pack);
    expect(result[1]!.rejected).toBe(true);
  });

  it("walks candidates in fused rank order whatever order they arrive in, and changes nothing else", () => {
    const input = four();
    const result = packToBudget([...input].reverse(), 600, skip());
    expect(ids(result)).toEqual(["k1", "k2", "k4"]);
    expect(result.map((c) => c.id)).toEqual(["k4", "k3", "k2", "k1"]);
    for (const chunk of result) {
      const before = input.find((c) => c.id === chunk.id)!;
      expect([chunk.score, chunk.rank, chunk.rawScore, chunk.provenance!.fusion]).toEqual([
        before.score,
        before.rank,
        before.rawScore,
        before.provenance!.fusion,
      ]);
    }
    expect(input[0]!.rejected).toBe(true);
  });

  it("refuses candidates without provenance", () => {
    const { provenance: _provenance, ...plain } = four()[0]!;
    expect(() => packToBudget([plain], 600, skip())).toThrow(/provenance/);
  });
});

describe("TC-RMT-014 packToBudget invariants (property)", () => {
  const input = fc.record({
    tokens: fc.array(fc.integer({ min: 1, max: 900 }), { minLength: 0, maxLength: 40 }),
    budget: fc.integer({ min: 1, max: 6000 }),
    overhead: fc.integer({ min: 0, max: 30 }),
    strategy: fc.constantFrom("greedy_skip" as const, "greedy_stop" as const),
  });

  it("packed chunks fit, are numbered in fused order, and every candidate comes back once", () => {
    fc.assert(
      fc.property(input, ({ tokens, budget, overhead, strategy }) => {
        const before = candidates(tokens);
        const result = packToBudget(before, budget, { strategy, overheadTokens: overhead });
        expect(result.map((c) => [c.id, c.score, c.rank])).toEqual(
          before.map((c) => [c.id, c.score, c.rank]),
        );
        const packed = packedOf(result);
        const used = packed.reduce((sum, c) => sum + c.provenance!.pack.tokens + overhead, 0);
        expect(used).toBeLessThanOrEqual(budget);
        packed.forEach((chunk, i) => {
          expect(chunk.provenance!.pack.order).toBe(i + 1);
          if (i > 0) {
            expect(chunk.rank).toBeGreaterThan(packed[i - 1]!.rank);
            expect(chunk.provenance!.pack.runningTotal!).toBeGreaterThan(
              packed[i - 1]!.provenance!.pack.runningTotal!,
            );
          }
        });
        expect(packed.at(-1)?.provenance!.pack.runningTotal ?? 0).toBe(used);
        for (const chunk of result) {
          expect(chunk.rejected).toBe(chunk.provenance!.pack.decision === "dropped");
        }
      }),
    );
  });

  it("greedy_stop: the packed set at a smaller budget is a prefix of the one at a larger budget", () => {
    fc.assert(
      fc.property(
        input,
        fc.integer({ min: 0, max: 3000 }),
        ({ tokens, budget, overhead }, extra) => {
          const small = ids(packToBudget(candidates(tokens), budget, stop(overhead)));
          const large = ids(packToBudget(candidates(tokens), budget + extra, stop(overhead)));
          expect(large.slice(0, small.length)).toEqual(small);
        },
      ),
    );
  });

  it("greedy_skip is not monotonic in the budget, so no such property is asserted", () => {
    // Tokens [200, 300, 100]: a budget of 300 packs k1 and, after skipping k2, k3. A budget of
    // 500 packs k1 and k2 and has no room left for k3 — packed at the smaller budget, dropped at
    // the larger one.
    const tokens = [200, 300, 100];
    expect(ids(packToBudget(candidates(tokens), 300, skip()))).toEqual(["k1", "k3"]);
    expect(ids(packToBudget(candidates(tokens), 500, skip()))).toEqual(["k1", "k2"]);
  });
});

describe("TC-RMT-015 the re-pack conformance check marks runs exact or approximate", () => {
  const rule = skip();
  const remote = () => makePipelineChunks();

  it("exact when the shared packer reproduces ids, order and running totals", () => {
    expect(repackConformance(remote(), 600, rule)).toEqual({ repack: "exact" });
  });

  it("approximate, with the reason, when the remote packed set differs from the declared rule", () => {
    const swapped = remote();
    // Under greedy_skip at 600, c2 (200 tokens) does not fit after c1 and c4; the remote side
    // packing it instead of c3 is not what the declared rule gives.
    const c2 = swapped.find((c) => c.id === "c2")!;
    const c3 = swapped.find((c) => c.id === "c3")!;
    c2.rejected = false;
    c2.provenance!.pack = { decision: "packed", tokens: 200, order: 3, runningTotal: 630 };
    c3.rejected = true;
    c3.provenance!.pack = {
      decision: "dropped",
      tokens: 150,
      reason: "budget",
      remoteReason: "budget",
    };
    const result = repackConformance(swapped, 600, rule);
    expect(result.repack).toBe("approximate");
    expect(result.detail).toMatch(/packed c1, c4, c2.*shared packer.*c1, c4, c3/);
    expect(swapped.find((c) => c.id === "c2")!.rejected).toBe(false);
  });

  it("approximate when the remote running totals include an overhead the rule does not declare", () => {
    const padded = remote();
    for (const chunk of padded) {
      const { pack } = chunk.provenance!;
      if (pack.decision === "packed") pack.runningTotal = pack.runningTotal! + 10 * pack.order!;
    }
    const result = repackConformance(padded, 600, rule);
    expect(result.repack).toBe("approximate");
    expect(result.detail).toMatch(/running totals/);
    // With the overhead declared the same totals are exact, at a budget they fit in (610 used).
    expect(repackConformance(padded, 630, skip(10)).repack).toBe("exact");
  });

  it("exact under greedy_stop only when the remote side stopped at the first chunk that did not fit", () => {
    expect(repackConformance(remote(), 600, stop()).repack).toBe("approximate");
  });
});
