// TC-REL-003: build and pack the CLI, install the tarball into an empty prefix, start it from an
// empty directory, and check the API, the UI and the SPA fallback on one port.
// Usage: pnpm smoke:pack   (needs registry access to install the package's dependencies)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = new URL("..", import.meta.url).pathname;
const cliDir = join(repo, "apps/cli");
const port = Number(process.env.SMOKE_PORT ?? 4444);
const work = mkdtempSync(join(tmpdir(), "rpi-smoke-"));
const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...opts });
const step = (message) => console.log(`\n▶ ${message}`);
const failures = [];
const check = (ok, message) => {
  console.log(`  ${ok ? "✓" : "✗"} ${message}`);
  if (!ok) failures.push(message);
};

step("build");
sh("pnpm", ["--filter", "rag-pipeline-inspector...", "build"], { cwd: repo, stdio: "inherit" });

step("pack");
const [packed] = JSON.parse(
  sh("npm", ["pack", "--json", "--pack-destination", work], { cwd: cliDir }),
);
const files = packed.files.map((f) => f.path);
console.log(`  ${packed.filename}: ${files.length} files, ${(packed.size / 1024).toFixed(0)} kB`);
for (const required of [
  "dist/cli.js",
  "dist/web/index.html",
  "dist/fixtures/sample.json",
  "README.md",
  "LICENSE",
])
  check(files.includes(required), `tarball contains ${required}`);
check(
  !files.some((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts")),
  "tarball has no TypeScript sources",
);
check(
  !files.some((f) => /(^|\/)(\.env|test|e2e)(\/|$)/.test(f)),
  "tarball has no tests or env files",
);

step("install into an empty prefix");
const prefix = join(work, "prefix");
sh(
  "npm",
  [
    "install",
    "--global",
    "--prefix",
    prefix,
    "--no-audit",
    "--no-fund",
    join(work, packed.filename),
  ],
  {
    stdio: "inherit",
  },
);
const bin = join(prefix, "bin", "rag-pipeline-inspector");
check(readdirSync(join(prefix, "bin")).includes("rag-pipeline-inspector"), "bin is linked");
check(sh(bin, ["--version"]).trim() === packed.version, `--version prints ${packed.version}`);

step(`start on port ${port} from an empty directory`);
const cwd = mkdtempSync(join(tmpdir(), "rpi-smoke-cwd-"));
const child = spawn(bin, ["--port", String(port)], {
  cwd,
  env: { ...process.env, RPI_TEST_MODE: "1", INIT_CWD: cwd },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.on("data", (d) => (output += d));
child.stderr.on("data", (d) => (output += d));
const base = `http://127.0.0.1:${port}`;
try {
  const started = Date.now();
  let health;
  while (Date.now() - started < 15_000) {
    health = await fetch(`${base}/health`).catch(() => undefined);
    if (health?.ok) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  check(health?.status === 200, "GET /health → 200");
  const page = { headers: { accept: "text/html" } };
  const index = await fetch(`${base}/`, page);
  const indexHtml = await index.text();
  check(index.status === 200 && indexHtml.includes('<div id="root">'), "GET / → index.html");
  const route = await fetch(`${base}/some/client/route`, page);
  check(
    route.status === 200 && (await route.text()) === indexHtml,
    "GET /some/client/route → index.html",
  );
  const asset = indexHtml.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  const script = asset ? await fetch(`${base}${asset}`) : undefined;
  check(script?.status === 200, `GET ${asset} → 200`);
  const query = await fetch(`${base}/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
  });
  const payload = await query.json();
  check(
    query.status === 200 && payload.retrievedChunks?.length > 0,
    "zero-config sample query works",
  );
} finally {
  child.kill();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed. Server output:\n${output}`);
  process.exit(1);
}
console.log("\nsmoke test passed");
