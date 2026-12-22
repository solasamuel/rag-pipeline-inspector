import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeRemotePipeline } from "../packages/testing/src";
import type { FakeRemotePipeline } from "../packages/testing/src";
import { scanFixtures } from "../scripts/scan-fixtures";
import { RecordingRefused, recordRemoteFixtures } from "../scripts/record-remote-fixtures";

const ROOT = resolve(import.meta.dirname, "..");
const CANARY = "rpi-canary-token-5f0c1d2e3a4b";
const fakes: FakeRemotePipeline[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const fake = () => {
  const created = createFakeRemotePipeline({ token: CANARY });
  fakes.push(created);
  return created;
};
const scratch = () => mkdtempSync(join(tmpdir(), "rpi-fixtures-"));
const MANIFEST = { paths: ["notes/calibration.md", "instruments/camera.md"] };

describe("TC-RMT-051 fixtures contain no token, no real host and no path outside the seeded vault", () => {
  it("the committed fixtures under fixtures/remote-pipeline/ pass the scan", () => {
    expect(scanFixtures(join(ROOT, "fixtures/remote-pipeline"))).toEqual([]);
  });

  it("the scan finds a canary, a Bearer value, a real .ts.net name and an off-manifest path", () => {
    const dir = scratch();
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(MANIFEST));
    mkdirSync(join(dir, "jalingo-v1"));
    writeFileSync(
      join(dir, "jalingo-v1", "search.json"),
      JSON.stringify({
        note: `token ${CANARY}`,
        header: "Bearer abcdefghijklmnop",
        host: "https://laptop.tail1234.ts.net/inspect",
        example: "https://envy.example-tailnet.ts.net",
        chunks: { c1: { path: "notes/calibration.md" }, c2: { path: "private/diary.md" } },
      }),
    );
    const problems = scanFixtures(dir).map((p) => p.rule);
    expect(problems.sort()).toEqual(["bearer", "canary", "path", "ts_net"]);
  });

  it("the CI check job runs the scan", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")).toMatch(
      /run: pnpm fixtures:scan/,
    );
    expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts).toMatchObject({
      "fixtures:scan": expect.stringContaining("scan-fixtures"),
      "fixtures:remote": expect.stringContaining("record-remote-fixtures"),
    });
  });

  it("records health and searches at 300, 600 and 1200 with the host replaced", async () => {
    const remote = fake();
    const out = join(scratch(), "jalingo-v1");
    const written = await recordRemoteFixtures({
      baseUrl: "http://127.0.0.1:7781",
      token: CANARY,
      fetch: remote.fetch,
      outDir: out,
      manifest: { paths: [...new Set(remote.corpus.chunks.map((c) => c.path))] },
      queries: ["What exposure time should I use for flat fields?"],
    });
    expect(written.map((f) => f.split("/").at(-1))).toEqual([
      "health.json",
      "search-what-exposure-time-should-i-use-for-flat-fields-300.json",
      "search-what-exposure-time-should-i-use-for-flat-fields-600.json",
      "search-what-exposure-time-should-i-use-for-flat-fields-1200.json",
    ]);
    expect(
      scanFixtures(out, {
        manifest: { paths: [...new Set(remote.corpus.chunks.map((c) => c.path))] },
      }),
    ).toEqual([]);
  });

  it("refuses to write when the instance echoes the token", async () => {
    const remote = fake();
    remote.setFault({ kind: "token-echo", status: 200 });
    const out = join(scratch(), "jalingo-v1");
    await expect(
      recordRemoteFixtures({
        baseUrl: "http://127.0.0.1:7781",
        token: CANARY,
        fetch: remote.fetch,
        outDir: out,
        manifest: { paths: [...new Set(remote.corpus.chunks.map((c) => c.path))] },
      }),
    ).rejects.toThrow(RecordingRefused);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
  });

  it("refuses to write when a path is not in the manifest", async () => {
    const remote = fake();
    const out = join(scratch(), "jalingo-v1");
    await expect(
      recordRemoteFixtures({
        baseUrl: "http://127.0.0.1:7781",
        token: CANARY,
        fetch: remote.fetch,
        outDir: out,
        manifest: MANIFEST,
      }),
    ).rejects.toThrow(/not in the seeded vault's manifest/);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
  });

  it("refuses an instance that does not declare the seeded test corpus", async () => {
    const remote = createFakeRemotePipeline({ token: CANARY, corpusKind: null });
    fakes.push(remote);
    await expect(
      recordRemoteFixtures({
        baseUrl: "http://127.0.0.1:7781",
        token: CANARY,
        fetch: remote.fetch,
        outDir: join(scratch(), "jalingo-v1"),
        manifest: MANIFEST,
      }),
    ).rejects.toThrow(/seeded-test/);
  });

  it("the script exits non-zero and writes nothing when the token is echoed", async () => {
    const remote = fake();
    remote.setFault({ kind: "token-echo", status: 200 });
    const url = await remote.listen();
    const out = join(scratch(), "jalingo-v1");
    const run = promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        join(ROOT, "scripts/record-remote-fixtures.ts"),
        "--url",
        url,
        "--out",
        out,
      ],
      { cwd: ROOT, env: { ...process.env, JALINGO_INSPECT_TOKEN: CANARY } },
    );
    await expect(run).rejects.toMatchObject({ code: 1 });
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]);
  }, 30_000);
});
