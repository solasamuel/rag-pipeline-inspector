// Records jalingo-v1 health and search responses from a research instance over the seeded test
// vault, at budgets 300, 600 and 1200 (TD-REMOTE-RECORDED, ARCHITECTURE §18.14). Only ever point
// it at the seeded research vault, never a personal one: it refuses an instance whose health
// document does not declare the seeded test corpus, replaces the host name, refuses to write
// anything that contains the token, and checks every path against the manifest.
// Usage: JALINGO_INSPECT_TOKEN=… pnpm fixtures:remote --url https://… [--out dir] [--token-env VAR]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { SEEDED_QUERIES } from "../packages/testing/src/reference-pipeline";
import { EXAMPLE_TAILNET_HOST, pathProblems, textProblems } from "./scan-fixtures";
import type { SeededManifest } from "./scan-fixtures";

export const RECORDED_BUDGETS = [300, 600, 1200] as const;
const TIMEOUT_MS = 30_000;

/** The recording was refused; nothing was written. */
export class RecordingRefused extends Error {
  override name = "RecordingRefused";
}

export interface RecordOptions {
  baseUrl: string;
  token: string;
  outDir: string;
  manifest: SeededManifest;
  fetch?: typeof fetch;
  queries?: readonly string[];
  budgets?: readonly number[];
}

const slug = (query: string) =>
  query
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Returns the files written. Writes nothing unless every response passes every check. */
export async function recordRemoteFixtures(options: RecordOptions): Promise<string[]> {
  const call = options.fetch ?? fetch;
  const base = new URL(options.baseUrl);
  const headers = { authorization: `Bearer ${options.token}`, accept: "application/json" };

  async function get(name: string, path: string, body?: unknown) {
    const response = await call(new URL(path, base), {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (text.includes(options.token)) {
      throw new RecordingRefused(
        `The response for ${name} contains the token; nothing was written`,
      );
    }
    if (response.status !== 200) {
      throw new RecordingRefused(
        `${name}: the instance answered ${response.status}; nothing was written`,
      );
    }
    return text;
  }

  const files: { name: string; text: string }[] = [];
  const healthText = await get("health.json", "/inspect/v1/health");
  const health = JSON.parse(healthText) as { corpus?: { kind?: string } };
  if (health.corpus?.kind !== "seeded-test") {
    throw new RecordingRefused(
      'The instance does not declare corpus.kind "seeded-test"; record only from the seeded research vault',
    );
  }
  files.push({ name: "health.json", text: healthText });
  for (const query of options.queries ?? SEEDED_QUERIES.map((q) => q.query)) {
    for (const budget of options.budgets ?? RECORDED_BUDGETS) {
      const name = `search-${slug(query)}-${budget}.json`;
      files.push({
        name,
        text: await get(name, "/inspect/v1/search", { query, budget, include_text: true }),
      });
    }
  }

  const hosts = [...new Set([base.host, base.hostname])];
  const sanitised = files.map(({ name, text }) => {
    let clean = text;
    for (const host of hosts) clean = clean.split(host).join(EXAMPLE_TAILNET_HOST);
    const document = JSON.parse(clean) as unknown;
    const problems = textProblems(clean);
    if (problems.length > 0) {
      throw new RecordingRefused(
        `${name} ${problems.map((p) => p.detail).join("; ")}; nothing was written`,
      );
    }
    const outside = pathProblems(document, options.manifest);
    if (outside.length > 0) {
      throw new RecordingRefused(
        `${name} has paths not in the seeded vault's manifest (${outside.join(", ")}); nothing was written`,
      );
    }
    return { name, text: `${JSON.stringify(document, null, 2)}\n` };
  });

  mkdirSync(options.outDir, { recursive: true });
  return sanitised.map(({ name, text }) => {
    const path = join(options.outDir, name);
    writeFileSync(path, text);
    return path;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      out: { type: "string", default: "fixtures/remote-pipeline/jalingo-v1" },
      "token-env": { type: "string", default: "JALINGO_INSPECT_TOKEN" },
      manifest: { type: "string", default: "fixtures/remote-pipeline/manifest.json" },
    },
  });
  const token = process.env[values["token-env"]];
  if (!values.url || !token) {
    console.error(
      `Usage: ${values["token-env"]}=… pnpm fixtures:remote --url <base URL> [--out dir]`,
    );
    process.exit(1);
  }
  recordRemoteFixtures({
    baseUrl: values.url,
    token,
    outDir: resolve(values.out),
    manifest: JSON.parse(readFileSync(values.manifest, "utf8")) as SeededManifest,
  }).then(
    (written) => console.log(`Recorded ${written.length} files into ${values.out}`),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : "Recording failed");
      process.exit(1);
    },
  );
}
