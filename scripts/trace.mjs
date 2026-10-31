import fs from "node:fs";
// Validates backlog ↔ test-plan links and regenerates test-plan summary + traceability.
// Usage: node scripts/trace.mjs <backlog.json> <test-plan.json> [--check]
const [backlogPath, planPath, flag] = process.argv.slice(2);
const checkOnly = flag === "--check";
const backlog = JSON.parse(fs.readFileSync(backlogPath, "utf8"));
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
const errors = [];

const epics = new Map(),
  features = new Map(),
  tasks = new Map();
const seen = new Set();
const dup = (id) => {
  if (seen.has(id)) errors.push(`duplicate id ${id}`);
  seen.add(id);
};
for (const e of backlog.epics) {
  dup(e.id);
  epics.set(e.id, e);
  for (const d of e.dependsOn)
    if (!backlog.epics.some((x) => x.id === d)) errors.push(`${e.id} depends on unknown ${d}`);
  for (const f of e.features) {
    dup(f.id);
    features.set(f.id, e.id);
    if (!f.id.startsWith(e.id.replace("EP", "FT"))) errors.push(`${f.id} not under ${e.id}`);
    for (const t of f.tasks) {
      dup(t.id);
      tasks.set(t.id, f.id);
      if (!t.id.startsWith(f.id.replace("FT", "TK"))) errors.push(`${t.id} not under ${f.id}`);
    }
  }
}

const suites = new Set(plan.testSuites.map((s) => s.id));
const caseIds = new Set();
for (const tc of plan.testCases) {
  if (caseIds.has(tc.id)) errors.push(`duplicate case ${tc.id}`);
  caseIds.add(tc.id);
  if (!suites.has(tc.suiteId)) errors.push(`${tc.id} unknown suite ${tc.suiteId}`);
  const { epicId, featureId, taskIds } = tc.links;
  if (!epics.has(epicId)) errors.push(`${tc.id} unknown epic ${epicId}`);
  if (features.get(featureId) !== epicId)
    errors.push(`${tc.id} feature ${featureId} not in ${epicId}`);
  if (!taskIds.length) errors.push(`${tc.id} has no tasks`);
  for (const t of taskIds) if (!tasks.has(t)) errors.push(`${tc.id} unknown task ${t}`);
}
for (const r of plan.strategy.risksAddressed)
  for (const c of r.cases) if (!caseIds.has(c)) errors.push(`risk references unknown ${c}`);

// Traceability: epic -> feature -> { testCases, tasks: { taskId: [cases] } }
const trace = {};
for (const e of backlog.epics) {
  trace[e.id] = { title: e.title, testCaseCount: 0, features: {} };
  for (const f of e.features) {
    trace[e.id].features[f.id] = {
      title: f.title,
      testCases: [],
      tasks: Object.fromEntries(f.tasks.map((t) => [t.id, []])),
    };
  }
}
for (const tc of plan.testCases) {
  const { epicId, featureId, taskIds } = tc.links;
  trace[epicId].features[featureId].testCases.push(tc.id);
  for (const t of taskIds)
    trace[features.get(tasks.get(t))].features[tasks.get(t)].tasks[t].push(tc.id);
}
const uncoveredFeatures = [],
  uncoveredTasks = [];
for (const e of Object.values(trace)) {
  const all = new Set();
  for (const [fid, f] of Object.entries(e.features)) {
    const taskCases = Object.values(f.tasks).flat();
    if (!f.testCases.length && !taskCases.length) uncoveredFeatures.push(fid);
    f.testCases.forEach((c) => all.add(c));
    taskCases.forEach((c) => all.add(c));
    for (const [tid, cs] of Object.entries(f.tasks)) {
      f.tasks[tid] = [...new Set(cs)];
      if (!cs.length) uncoveredTasks.push(tid);
    }
  }
  e.testCaseCount = all.size;
}
if (uncoveredFeatures.length) errors.push(`features without tests: ${uncoveredFeatures}`);

const count = (k) => plan.testCases.reduce((a, tc) => ((a[tc[k]] = (a[tc[k]] ?? 0) + 1), a), {});
plan.summary = {
  totalTestCases: plan.testCases.length,
  byPriority: count("priority"),
  byLevel: count("level"),
  byType: count("type"),
  backlogCoverage: {
    epics: `${Object.values(trace).filter((e) => e.testCaseCount).length}/${epics.size}`,
    features: `${features.size - uncoveredFeatures.length}/${features.size}`,
    tasks: `${tasks.size - uncoveredTasks.length}/${tasks.size}`,
    tasksWithoutDirectTestCase: uncoveredTasks,
    note: "Tasks without a direct test case are setup/docs/ops tasks verified by CI runs or by the feature-level cases of their parent feature.",
  },
};
plan.traceability = trace;

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
// keep key order: meta, strategy, summary, testSuites, testCases, traceability
const { meta, strategy, summary, testSuites, testCases, traceability } = plan;
const output =
  JSON.stringify({ meta, strategy, summary, testSuites, testCases, traceability }, null, 2) + "\n";
if (checkOnly) {
  if (fs.readFileSync(planPath, "utf8") !== output) {
    console.error(`${planPath} summary/traceability is out of date: run \`pnpm docs:trace\``);
    process.exit(1);
  }
  console.log("traceability up to date");
  process.exit(0);
}
fs.writeFileSync(planPath, output);
console.log(JSON.stringify(summary, null, 2));
console.log(`backlog: ${epics.size} epics, ${features.size} features, ${tasks.size} tasks`);
