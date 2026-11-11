import { percentile } from "./check";
import type { PerfCase } from "./cases";
import type { PerfResult } from "./check";

/** Times `operation` after warm-up runs, so JIT compilation is not counted. */
export async function measure(perfCase: PerfCase): Promise<PerfResult> {
  const operation = await perfCase.setup();
  for (let i = 0; i < perfCase.warmup; i++) await operation();
  const samples: number[] = [];
  for (let i = 0; i < perfCase.iterations; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    id: perfCase.id,
    title: perfCase.title,
    budgetMs: perfCase.budgetMs,
    p50: round(percentile(samples, 0.5)),
    p95: round(percentile(samples, 0.95)),
    samples: samples.length,
  };
}

/**
 * Median time of a fixed floating-point workload (1024-dim dot products). Baselines are stored
 * with it, so a slower CI machine is not mistaken for a regression.
 */
export function calibrate(): number {
  const a = Float64Array.from({ length: 1024 }, (_, i) => Math.sin(i));
  const b = Float64Array.from({ length: 1024 }, (_, i) => Math.cos(i));
  const times: number[] = [];
  let sink = 0;
  for (let round = 0; round < 15; round++) {
    const start = performance.now();
    for (let n = 0; n < 20_000; n++) {
      let dot = 0;
      for (let i = 0; i < 1024; i++) dot += a[i]! * b[i]!;
      sink += dot;
    }
    times.push(performance.now() - start);
  }
  if (Number.isNaN(sink)) throw new Error("unreachable");
  return Math.round(percentile(times, 0.5) * 100) / 100;
}
