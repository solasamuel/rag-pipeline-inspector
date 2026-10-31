import { describe, expect, it } from "vitest";
import { buildHistogram } from "../src/histogram";

describe("TC-RET-004 buildHistogram bucket boundaries", () => {
  it("counts scores into 10 buckets with 1.0 in the last", () => {
    expect(buildHistogram([0, 0.0999, 0.1, 0.5, 0.95, 1.0])).toEqual([
      2, 1, 0, 0, 0, 1, 0, 0, 0, 2,
    ]);
  });

  it("returns ten zeros for no scores", () => {
    expect(buildHistogram([])).toEqual(Array(10).fill(0));
  });

  it("is not thrown off by floating point at bucket edges", () => {
    expect(buildHistogram([0.3, 0.7, 0.6000000000000001])).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0]);
  });
});
