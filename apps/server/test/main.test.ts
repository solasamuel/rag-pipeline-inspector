import { mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/main";

const SAMPLE = new URL("../../../fixtures/sample.json", import.meta.url).pathname;

function run(
  argv: string[],
  env: Record<string, string> = {},
  extra: Record<string, unknown> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const result = main({
    argv,
    env: { RPI_TEST_MODE: "1", ...env },
    cwd: tmpdir(),
    version: "9.8.7",
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...extra,
  });
  return { result, out, err };
}

describe("CLI entrypoint (TK-12.02.02)", () => {
  it("--help lists the flags and exits 0", async () => {
    const { result, out } = run(["--help"]);
    expect(await result).toMatchObject({ exitCode: 0 });
    const text = out.join("\n");
    for (const flag of ["--port", "--host", "--config", "--allow-remote", "--version"])
      expect(text).toContain(flag);
    expect(text).toMatch(/ANTHROPIC_API_KEY/);
  });

  it("--version prints the package version", async () => {
    const { result, out } = run(["--version"]);
    expect(await result).toMatchObject({ exitCode: 0 });
    expect(out).toEqual(["9.8.7"]);
  });

  it("rejects an unknown flag with a short message instead of a stack trace", async () => {
    const { result, err } = run(["--prot", "4444"]);
    expect(await result).toMatchObject({ exitCode: 1 });
    expect(err.join("\n")).toMatch(/--prot/);
    expect(err.join("\n")).toMatch(/--help/);
    expect(err.join("\n")).not.toMatch(/at .*\.ts:\d+/);
  });

  it("accepts the `--` separator that `pnpm dev -- --port 4000` passes through", async () => {
    const { result, out } = run(["--", "--version"]);
    expect(await result).toMatchObject({ exitCode: 0 });
    expect(out).toEqual(["9.8.7"]);
    const { result: invalid, err } = run(["--", "--port", "99999"]);
    expect(await invalid).toMatchObject({ exitCode: 1 });
    expect(err.join("\n")).toMatch(/port/);
    expect(err.join("\n")).not.toMatch(/positional/);
  });

  it("reports invalid configuration and exits 1", async () => {
    const { result, err } = run(["--port", "99999"]);
    expect(await result).toMatchObject({ exitCode: 1 });
    expect(err.join("\n")).toMatch(/port/);
  });

  it("reports a port that is already in use, without a stack trace", async () => {
    const { createServer } = await import("node:net");
    const holder = createServer();
    await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
    const { port } = holder.address() as AddressInfo;
    try {
      const { result, err } = run(["--port", String(port)]);
      expect(await result).toMatchObject({ exitCode: 1 });
      expect(err.join("\n")).toMatch(
        new RegExp(`Port ${port} on 127\\.0\\.0\\.1 is already in use`),
      );
      expect(err.join("\n")).toMatch(/--port/);
    } finally {
      await new Promise((r) => holder.close(r));
    }
  });

  it("starts from any directory using the bundled sample store and web root", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "rpi-cwd-"));
    const web = await mkdtemp(join(tmpdir(), "rpi-web-"));
    await writeFile(join(web, "index.html"), "<!doctype html><title>inspector</title>");
    const { result, out } = run(["--port", "0"], {}, { cwd, samplePath: SAMPLE, webRoot: web });
    const { server } = await result;
    try {
      const { port } = server!.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      expect(out.join("\n")).toContain(base);
      expect(
        await (await fetch(`${base}/`, { headers: { accept: "text/html" } })).text(),
      ).toContain("inspector");
      const query = await fetch(`${base}/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: "How do I calibrate the spectrograph?",
          adapterId: "sample",
        }),
      });
      expect(query.status).toBe(200);
    } finally {
      await new Promise((r) => server!.close(r));
    }
  });
});
