// Scans remote-pipeline fixtures for anything that must never be committed (TC-RMT-051):
// canary secrets, Bearer values, tailnet names other than the documented example, and note
// paths outside the seeded vault's manifest. Usage: pnpm fixtures:scan [dir]
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const EXAMPLE_TAILNET_HOST = "envy.example-tailnet.ts.net";

export interface FixtureProblem {
  file: string;
  rule: "canary" | "bearer" | "ts_net" | "path";
  /** Never repeats a secret value. */
  detail: string;
}

export interface SeededManifest {
  paths: string[];
}

const CANARY = /canary/i;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/;
const TS_NET = /\b(?:[a-z0-9-]+\.)+ts\.net\b/gi;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Every string value under a "path" key, at any depth. */
function notePaths(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) notePaths(item, out);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "path" && typeof item === "string") out.push(item);
      else notePaths(item, out);
    }
  }
  return out;
}

/** Text checks shared by the scan and the recording script. */
export function textProblems(text: string): Omit<FixtureProblem, "file">[] {
  const problems: Omit<FixtureProblem, "file">[] = [];
  if (CANARY.test(text)) problems.push({ rule: "canary", detail: "contains a canary string" });
  if (BEARER.test(text)) problems.push({ rule: "bearer", detail: "contains a Bearer value" });
  const hosts = [...new Set(text.match(TS_NET) ?? [])].filter(
    (host) => host.toLowerCase() !== EXAMPLE_TAILNET_HOST,
  );
  if (hosts.length > 0) {
    problems.push({ rule: "ts_net", detail: `names a tailnet host: ${hosts.join(", ")}` });
  }
  return problems;
}

export function pathProblems(document: unknown, manifest: SeededManifest): string[] {
  const allowed = new Set(manifest.paths);
  return [...new Set(notePaths(document))].filter((path) => !allowed.has(path));
}

export function scanFixtures(
  dir: string,
  options: { manifest?: SeededManifest } = {},
): FixtureProblem[] {
  const manifestFile = join(dir, "manifest.json");
  const manifest =
    options.manifest ??
    (existsSync(manifestFile)
      ? (JSON.parse(readFileSync(manifestFile, "utf8")) as SeededManifest)
      : { paths: [] });
  const problems: FixtureProblem[] = [];
  for (const path of filesUnder(dir)) {
    const file = relative(dir, path);
    const text = readFileSync(path, "utf8");
    for (const problem of textProblems(text)) problems.push({ file, ...problem });
    if (path.endsWith(".json") && path !== manifestFile) {
      const outside = pathProblems(JSON.parse(text) as unknown, manifest);
      if (outside.length > 0) {
        problems.push({
          file,
          rule: "path",
          detail: `paths not in the seeded vault's manifest: ${outside.join(", ")}`,
        });
      }
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = resolve(process.argv[2] ?? "fixtures/remote-pipeline");
  const problems = scanFixtures(dir);
  for (const { file, rule, detail } of problems) console.error(`${file}: ${rule}: ${detail}`);
  if (problems.length > 0) process.exit(1);
  console.log(`fixtures:scan: ${relative(process.cwd(), dir)} is clean`);
}
