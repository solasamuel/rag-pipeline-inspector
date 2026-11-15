import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { secretsOf } from "../src/redact";
import { createRuntime } from "../src/runtime";
import { createTestModeClaudeFetch } from "../src/test-mode";
import { captureLogs, postJson, testApp } from "./helpers";

const SPECTROGRAPH_QUERY = "How do I calibrate the spectrograph?";
/** Distinctive text from the sample chunk, the built prompt and the test-mode answer. */
const CONTENT = [
  SPECTROGRAPH_QUERY,
  "bracket every target with thorium-argon arcs",
  "[Source: instruments/spectrograph.md]",
  "According to instruments/spectrograph.md",
];

describe("TC-SEC-007 content is not logged at info level", () => {
  const run = async (env: Record<string, string>) => {
    const { config, runtime } = testApp(env);
    const logs = captureLogs({ level: config.logLevel, content: config.logContent });
    const app = createApp({ config, ...runtime, logger: logs.logger });
    const body = { query: SPECTROGRAPH_QUERY, adapterId: "sample" };
    expect((await app.request("/query", postJson(body))).status).toBe(200);
    await (await app.request("/query/stream", postJson(body))).text();
    return logs;
  };

  it("logs stage events with requestId and durations, and no chunk, prompt or response text", async () => {
    const logs = await run({ LOG_LEVEL: "info" });
    const ends = logs.entries().filter((e) => e.event === "stage_end");
    for (const stage of ["retrieval", "prompt", "generation", "attribution"]) {
      const entries = ends.filter((e) => e.stage === stage);
      expect(entries, stage).toHaveLength(2);
      for (const entry of entries) {
        expect(entry.requestId).toEqual(expect.any(String));
        expect(entry.durationMs).toEqual(expect.any(Number));
      }
    }
    expect(logs.entries().filter((e) => e.event === "stage_start")).toHaveLength(8);
    expect(ends.find((e) => e.stage === "retrieval")).toMatchObject({
      adapter: "sample",
      adapterKind: "in-memory",
      chunks: expect.any(Number),
    });
    expect(ends.find((e) => e.stage === "generation")).toMatchObject({
      model: "claude-sonnet-5-5",
      outputTokens: expect.any(Number),
    });
    expect(logs.entries().filter((e) => e.event === "request")).toHaveLength(2);
    for (const text of CONTENT) expect(logs.text()).not.toContain(text);
  });

  it("debug level alone still keeps content out", async () => {
    const logs = await run({ LOG_LEVEL: "debug" });
    for (const text of CONTENT) expect(logs.text()).not.toContain(text);
  });

  it("includes content at debug level with RPI_LOG_CONTENT=1", async () => {
    const logs = await run({ LOG_LEVEL: "debug", RPI_LOG_CONTENT: "1" });
    const content = logs.entries().filter((e) => e.event === "stage_content");
    expect(content.length).toBeGreaterThan(0);
    for (const entry of content) expect(entry.level).toBe(20);
    for (const text of CONTENT) expect(logs.text()).toContain(text);
  });

  it("ignores RPI_LOG_CONTENT at info level", async () => {
    const logs = await run({ LOG_LEVEL: "info", RPI_LOG_CONTENT: "1" });
    for (const text of CONTENT) expect(logs.text()).not.toContain(text);
  });
});

describe("TC-SEC-006 canary secrets never appear in logs, responses, exports or cache", () => {
  const CANARIES = {
    claude: "sk-ant-api03-CANARYclaude7f3a",
    voyage: "pa-CANARYvoyage19be",
    supabase: "sb_publishable_CANARYsupabase42",
  };
  afterEach(() => vi.unstubAllGlobals());

  /** An upstream that echoes every header back in its error bodies, as a careless proxy might. */
  function hostileUpstream() {
    const mode = { claude: "ok" as "ok" | "fail", voyage: "ok" as "ok" | "fail" };
    const claudeOk = createTestModeClaudeFetch();
    const echo = (init?: RequestInit) =>
      JSON.stringify(Object.fromEntries(new Headers(init?.headers).entries()));
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("api.anthropic.com")) {
        if (mode.claude === "ok") return claudeOk(input, init);
        return Response.json(
          {
            type: "error",
            error: { type: "authentication_error", message: `bad key ${echo(init)}` },
          },
          { status: 401 },
        );
      }
      if (url.includes("api.voyageai.com")) {
        if (mode.voyage === "fail")
          return new Response(`{"detail":"rejected ${echo(init)}"}`, { status: 401 });
        const { input: texts } = JSON.parse(String(init?.body)) as { input: string[] };
        return Response.json({
          data: texts.map((text, index) => ({
            index,
            embedding: Array.from({ length: 1024 }, (_, d) => Math.sin(text.length + d)),
          })),
          model: "voyage-3.5",
          usage: { total_tokens: 10 },
        });
      }
      // Supabase/PostgREST
      return new Response(`{"message":"JWT invalid ${echo(init)}","code":"PGRST301"}`, {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });
    return { fetch, mode };
  }

  it("scans every surface after exercising success and error paths", async () => {
    const upstream = hostileUpstream();
    vi.stubGlobal("fetch", upstream.fetch);
    const dir = await mkdtemp(join(tmpdir(), "rpi-canary-"));
    await writeFile(
      join(dir, "faq.md"),
      "Refunds are issued within five working days of the return arriving.",
    );
    const { config } = loadConfig({
      argv: [],
      env: {
        ANTHROPIC_API_KEY: CANARIES.claude,
        VOYAGE_API_KEY: CANARIES.voyage,
        RPI_CACHE_DIR: join(dir, ".cache"),
        LOG_LEVEL: "debug",
      },
      cwd: new URL("../../../", import.meta.url).pathname,
      readFile: (p) =>
        p.endsWith("rag-inspector.config.json")
          ? JSON.stringify({
              adapters: [
                {
                  id: "sample",
                  kind: "in-memory",
                  options: { path: "fixtures/sample.json" },
                  embeddingProvider: "fake:256",
                },
                { id: "docs", kind: "file-directory", options: { root: dir } },
                {
                  id: "supa",
                  kind: "supabase",
                  options: {
                    url: "https://canary.supabase.co",
                    key: CANARIES.supabase,
                    embeddingDimensions: 1024,
                  },
                },
              ],
            })
          : undefined,
    });
    // Wired as in production: the logger knows the configured secret values.
    const logs = captureLogs({ level: "debug", secrets: secretsOf(config) });
    const runtime = createRuntime(config, (message) => logs.logger.warn(message));
    const app = createApp({ config, ...runtime, logger: logs.logger });

    app.get("/__boom", () => {
      throw new Error(`exploded with ${CANARIES.claude}`);
    });
    const bodies: string[] = [];
    const call = async (path: string, init?: RequestInit) => {
      const res = await app.request(path, init);
      bodies.push(
        `${path} ${res.status}\n${JSON.stringify([...res.headers])}\n${await res.text()}`,
      );
      return res;
    };
    const query = (adapterId: string) =>
      postJson({ query: "How long do refunds take?", adapterId });

    await call("/health");
    await call("/adapters");
    await call("/config/defaults");
    await call("/query", query("sample")); // success
    await call("/query", query("docs")); // file adapter indexing through Voyage, then success
    await call("/adapters/supa/connect", { method: "POST" }); // Supabase rejects the key
    await call("/query", query("supa"));
    upstream.mode.claude = "fail";
    await call("/query", query("sample")); // generation error inside the payload
    await call("/query/stream", query("sample"));
    await call("/tokens/count", postJson({ system: "s", user: "u" }));
    upstream.mode.voyage = "fail";
    await call("/adapters/docs/connect", { method: "POST" }); // cached, so reindex succeeds
    await call("/query", query("docs")); // query embedding fails
    await call("/adapters", {});
    await call("/__boom");

    // The upstreams really saw the keys, so a leak would have something to leak.
    const sent = JSON.stringify(
      upstream.fetch.mock.calls.map(([, init]) => [...new Headers(init?.headers)]),
    );
    for (const canary of Object.values(CANARIES)) expect(sent).toContain(canary);
    expect(bodies.some((b) => b.startsWith("/query 200") && b.includes("GENERATION_FAILED"))).toBe(
      true,
    );

    const cache = await readFile(join(dir, ".cache", "embeddings-cache.json"), "utf8");
    // A /query body is exactly what Export writes to disk, so responses cover exports too.
    const surfaces = { logs: logs.text(), responses: bodies.join("\n\n"), cache };
    for (const [surface, text] of Object.entries(surfaces)) {
      expect(text.length, surface).toBeGreaterThan(0);
      for (const [name, canary] of Object.entries(CANARIES)) {
        expect(text.includes(canary), `${name} key in ${surface}`).toBe(false);
        // Not even a long fragment of it.
        expect(text.includes(canary.slice(4, -4)), `${name} key fragment in ${surface}`).toBe(
          false,
        );
      }
    }
  });
});
