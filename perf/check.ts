// Budget and regression checks for `pnpm perf --check` (TC-PRF-001..005, ARCHITECTURE §12.5).

export interface PerfResult {
  id: string;
  title: string;
  budgetMs: number;
  p50: number;
  p95: number;
  samples: number;
}

export interface PerfRun {
  /** Time of a fixed CPU workload on this machine, used to compare runs across machines. */
  calibrationMs: number;
  results: PerfResult[];
}

export interface PerfBaseline {
  calibrationMs: number;
  results: Record<string, { p95: number }>;
}

export interface CheckOptions {
  /** Allowed slowdown against the baseline (0.25 = 25%). */
  tolerance?: number;
  /** Differences below this are timer noise, not regressions. */
  minSlackMs?: number;
}

export interface CheckRow {
  id: string;
  title: string;
  p95: number;
  budgetMs: number;
  /** Baseline p95 scaled to this machine's speed. */
  expectedP95: number | undefined;
  /** Fractional change against expectedP95. */
  change: number | undefined;
}

/** Nearest-rank percentile. */
export function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]!;
}

const ms = (n: number) => `${n.toFixed(1)} ms`;

export function checkRun(
  run: PerfRun,
  baseline?: PerfBaseline,
  { tolerance = 0.25, minSlackMs = 1 }: CheckOptions = {},
): { failures: string[]; rows: CheckRow[] } {
  const failures: string[] = [];
  const speed = baseline ? run.calibrationMs / baseline.calibrationMs : 1;
  const rows = run.results.map((result): CheckRow => {
    if (result.p95 > result.budgetMs) {
      failures.push(`${result.id}: p95 ${ms(result.p95)} is over its budget ${result.budgetMs} ms`);
    }
    const base = baseline?.results[result.id];
    const expectedP95 = base ? base.p95 * speed : undefined;
    const change = expectedP95 ? result.p95 / expectedP95 - 1 : undefined;
    if (
      expectedP95 !== undefined &&
      change !== undefined &&
      change > tolerance &&
      result.p95 - expectedP95 > minSlackMs
    ) {
      failures.push(
        `${result.id}: p95 ${ms(result.p95)} is ${Math.round(change * 100)}% slower than baseline (${ms(expectedP95)} on this machine)`,
      );
    }
    return {
      id: result.id,
      title: result.title,
      p95: result.p95,
      budgetMs: result.budgetMs,
      expectedP95,
      change,
    };
  });
  return { failures, rows };
}
