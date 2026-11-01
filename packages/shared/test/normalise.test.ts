import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWarningCollector, normaliseScore } from "../src/normalise";
import type { DistanceMetric } from "../src/types";

const map = (values: number[], metric: DistanceMetric, options = {}) =>
  values.map((v) => normaliseScore(v, metric, options));

describe("TC-RET-001 normaliseScore maps each metric per spec table", () => {
  it("clamps cosine similarity into [0, 1]", () => {
    expect(map([-0.5, 0, 0.8, 1.2], "cosine_similarity")).toEqual([0, 0, 0.8, 1]);
  });

  it("inverts cosine distance", () => {
    expect(map([0, 0.2, 1.5], "cosine_distance")).toEqual([1, 0.8, 0]);
  });

  it("maps plain L2 distance assuming unit vectors", () => {
    expect(map([0, 1, 3], "l2")).toEqual([1, 0.5, 0]);
  });

  it("maps squared L2 distance (Chroma's l2 space)", () => {
    expect(map([0, 2, 5], "l2", { squared: true })).toEqual([1, 0.5, 0]);
  });

  it("rescales inner product and warns once about non-unit vectors", () => {
    const collector = createWarningCollector();
    const scores = [-1, 0, 1, 3, 4].map((v) =>
      normaliseScore(v, "inner_product", { onWarning: collector.warn }),
    );
    expect(scores).toEqual([0, 0.5, 1, 1, 1]);
    expect(collector.warnings).toHaveLength(1);
    expect(collector.warnings[0]).toMatch(/not unit-normalised/);
  });
});

const finite = fc.double({ min: -10, max: 10, noNaN: true });
const SIMILARITIES: DistanceMetric[] = ["cosine_similarity", "inner_product"];
const DISTANCES: DistanceMetric[] = ["cosine_distance", "l2"];

describe("TC-RET-002 normaliseScore output range and monotonicity (property)", () => {
  it("always returns a value in [0, 1]", () => {
    fc.assert(
      fc.property(
        finite,
        fc.constantFrom(...SIMILARITIES, ...DISTANCES),
        fc.boolean(),
        (v, m, squared) => {
          const score = normaliseScore(v, m, { squared });
          return Number.isFinite(score) && score >= 0 && score <= 1;
        },
      ),
    );
  });

  it("never ranks a higher similarity below a lower one", () => {
    fc.assert(
      fc.property(finite, finite, fc.constantFrom(...SIMILARITIES), (a, b, m) => {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        return normaliseScore(lo, m) <= normaliseScore(hi, m);
      }),
    );
  });

  it("never ranks a smaller distance below a larger one", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 10, noNaN: true }),
        finite,
        fc.constantFrom(...DISTANCES),
        fc.boolean(),
        (a, b, m, squared) => {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          return normaliseScore(lo, m, { squared }) >= normaliseScore(hi, m, { squared });
        },
      ),
    );
  });
});

describe("TC-RET-003 normaliseScore handles non-finite and unknown metric", () => {
  it("maps NaN and ±Infinity to 0 with a warning each", () => {
    const collector = createWarningCollector();
    const scores = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].map((v) =>
      normaliseScore(v, "cosine_similarity", { onWarning: collector.warn }),
    );
    expect(scores).toEqual([0, 0, 0]);
    expect(collector.warnings).toEqual([
      "Vector store returned a non-finite score (NaN); treated as 0",
      "Vector store returned a non-finite score (Infinity); treated as 0",
      "Vector store returned a non-finite score (-Infinity); treated as 0",
    ]);
  });

  it("throws for an unknown metric instead of passing the raw value through", () => {
    expect(() => normaliseScore(0.4, "manhattan" as DistanceMetric)).toThrow(
      /Unknown distance metric "manhattan"/,
    );
  });
});
