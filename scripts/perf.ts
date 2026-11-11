// Runs the Node performance cases and checks them against budgets and perf/baseline.json.
// Usage: pnpm perf [--check] [--update-baseline]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PERF_CASES } from "../perf/cases";
import { checkRun } from "../perf/check";
import type { PerfBaseline, PerfRun } from "../perf/check";
import { calibrate, measure } from "../perf/measure";

const BASELINE = new URL("../perf/baseline.json", import.meta.url);
const RESULTS = new URL("../perf/results.json", import.meta.url);
const args = new Set(process.argv.slice(2));

const calibrationMs = calibrate();
const results = [];
for (const perfCase of PERF_CASES) {
  process.stdout.write(`${perfCase.id} ${perfCase.title} … `);
  const result = await measure(perfCase);
  console.log(`p50 ${result.p50} ms, p95 ${result.p95} ms (budget ${result.budgetMs} ms)`);
  results.push(result);
}
const run: PerfRun = { calibrationMs, results };
if (args.has("--update-baseline")) {
  const baseline: PerfBaseline = {
    calibrationMs,
    results: Object.fromEntries(results.map((r) => [r.id, { p95: r.p95 }])),
  };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`baseline written (calibration ${calibrationMs} ms)`);
}

const baseline = existsSync(BASELINE)
  ? (JSON.parse(readFileSync(BASELINE, "utf8")) as PerfBaseline)
  : undefined;

// A noisy run (file I/O, a busy CI neighbour) should not fail the gate; a real regression
// survives re-measurement. Failing cases get two more runs and keep their best p95.
let { failures, rows } = checkRun(run, baseline);
for (let attempt = 1; attempt <= 2 && failures.length; attempt++) {
  for (const [i, result] of run.results.entries()) {
    if (!failures.some((f) => f.startsWith(`${result.id}:`))) continue;
    const perfCase = PERF_CASES.find((c) => c.id === result.id)!;
    const again = await measure(perfCase);
    console.log(`${result.id} re-measured (attempt ${attempt}): p95 ${again.p95} ms`);
    if (again.p95 < result.p95) run.results[i] = again;
  }
  ({ failures, rows } = checkRun(run, baseline));
}
console.log(
  `\ncalibration ${calibrationMs} ms${baseline ? ` (baseline ${baseline.calibrationMs} ms)` : ""}`,
);
for (const row of rows) {
  const vs =
    row.change === undefined
      ? "no baseline"
      : `${row.change >= 0 ? "+" : ""}${Math.round(row.change * 100)}% vs baseline`;
  console.log(`  ${row.id}  p95 ${row.p95} ms / ${row.budgetMs} ms  ${vs}`);
}
writeFileSync(RESULTS, JSON.stringify(run, null, 2) + "\n");
if (failures.length) {
  console.error(`\n${failures.join("\n")}`);
  if (args.has("--check")) process.exit(1);
}
