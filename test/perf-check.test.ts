import { describe, expect, it } from "vitest";
import { checkRun, percentile } from "../perf/check";
import type { PerfBaseline, PerfRun } from "../perf/check";

const run = (p95: number, calibrationMs = 10, budgetMs = 50): PerfRun => ({
  calibrationMs,
  results: [{ id: "TC-PRF-001", title: "search", budgetMs, p50: p95 / 2, p95, samples: 30 }],
});
const baseline = (p95: number, calibrationMs = 10): PerfBaseline => ({
  calibrationMs,
  results: { "TC-PRF-001": { p95 } },
});

describe("percentile", () => {
  it("uses the nearest-rank method", () => {
    const samples = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(samples, 0.95)).toBe(19);
    expect(percentile(samples, 0.5)).toBe(10);
    expect(percentile([7], 0.95)).toBe(7);
  });
});

describe("TC-PRF-001 regression check: budgets and > 25% regressions vs baseline fail", () => {
  it("passes within budget and within 25% of the baseline", () => {
    expect(checkRun(run(12), baseline(10)).failures).toEqual([]);
  });

  it("fails when p95 exceeds the budget, baseline or not", () => {
    expect(checkRun(run(60)).failures).toEqual([
      expect.stringMatching(/TC-PRF-001.*p95 60(\.0)? ms.*budget 50 ms/),
    ]);
  });

  it("fails on a regression of more than 25%", () => {
    expect(checkRun(run(13), baseline(10)).failures).toEqual([
      expect.stringMatching(/TC-PRF-001.*30% slower than baseline/),
    ]);
  });

  it("scales the baseline by machine speed, measured by the calibration loop", () => {
    // Twice as slow a machine: 20 ms against a 10 ms baseline is no regression.
    expect(checkRun(run(20, 20), baseline(10, 10)).failures).toEqual([]);
    // Same machine speed: it is.
    expect(checkRun(run(20, 10), baseline(10, 10)).failures).toHaveLength(1);
  });

  it("ignores regressions smaller than 1 ms, which are timer noise", () => {
    expect(checkRun(run(0.9), baseline(0.4)).failures).toEqual([]);
  });

  it("reports a case with no baseline without failing", () => {
    const { failures, rows } = checkRun(run(12), { calibrationMs: 10, results: {} });
    expect(failures).toEqual([]);
    expect(rows[0]).toMatchObject({ id: "TC-PRF-001", p95: 12, budgetMs: 50, change: undefined });
  });
});
