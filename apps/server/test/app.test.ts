import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeClient } from "@rpi/core";
import { InspectionPayloadSchema, summariseAttribution } from "@rpi/shared";
import { claudeFixtureFetch } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { UNGROUNDED_QUERY } from "../src/test-mode";
import { createApp } from "../src/app";
import { postJson, readJson, testApp } from "./helpers";

const CANARY = "sk-ant-CANARY-91c2d0";

describe("TC-API-002 GET /health reports status without secret values", () => {
  it("returns adapters and key presence booleans only", async () => {
    const { app } = testApp({ ANTHROPIC_API_KEY: CANARY });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(CANARY);
    expect(JSON.parse(text)).toMatchObject({
      status: "ok",
      testMode: true,
      keys: { anthropic: true, voyage: false, openai: false },
      adapters: [{ id: "sample", kind: "in-memory", status: "unconnected" }],
    });
  });
});

describe("TC-API-003 request ids and the error envelope", () => {
  it("sets X-Request-Id on every response and echoes it in errors", async () => {
    const { app } = testApp();
    const ok = await app.request("/health");
    expect(ok.headers.get("x-request-id")).toBeTruthy();

    const bad = await app.request("/query", postJson({ query: "" }));
    expect(bad.status).toBe(400);
    const body = await readJson(bad);
    expect(body).toMatchObject({
      error: { code: "VALIDATION_ERROR", requestId: bad.headers.get("x-request-id") },
    });
  });

  it("hides internals for unexpected errors", async () => {
    const { app } = testApp();
    app.get("/__boom", () => {
      throw new Error("secret stack detail");
    });
    const res = await app.request("/__boom");
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
    expect(text).not.toContain("secret stack detail");
  });
});

describe("TC-API-004 POST /query happy path", () => {
  it("returns a schema-valid payload from the sample adapter", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
    );
    expect(res.status).toBe(200);
    const payload = InspectionPayloadSchema.parse(await readJson(res));
    expect(payload.schemaVersion).toBe("1");
    expect(payload.retrievedChunks.length).toBeGreaterThan(0);
    expect(payload.retrievedChunks[0]!.source).toBe("instruments/spectrograph.md");
    const scores = payload.retrievedChunks.map((c) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(payload.response.text).toMatch(/instruments\/spectrograph\.md/);
    expect(payload.response.error).toBeUndefined();
  });
});

describe("TC-API-005 defaults are echoed in payload.request", () => {
  it("fills topK, threshold, template, ordering, attribution and model", async () => {
    const { app } = testApp();
    const payload = await readJson(
      await app.request("/query", postJson({ query: "q?", adapterId: "sample" })),
    );
    expect(payload.request).toMatchObject({
      adapterId: "sample",
      topK: 5,
      threshold: 0.7,
      chunkOrdering: "score",
      attribution: { enabled: true, llmPass: "auto" },
      model: "claude-sonnet-5-5",
      maxTokens: 1024,
    });
    expect(payload.request.systemPromptTemplate).toContain("{{chunks}}");
  });
});

describe("TC-API-006 invalid input and unknown adapters are rejected", () => {
  it("400 with field details for a bad threshold", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson({ query: "q", adapterId: "sample", threshold: "high" }),
    );
    expect(res.status).toBe(400);
    const { error } = await readJson(res);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.details.issues.map((i: { path: string }) => i.path)).toContain("threshold");
  });

  it("404 listing available adapters", async () => {
    const { app } = testApp();
    const res = await app.request("/query", postJson({ query: "q", adapterId: "nope" }));
    expect(res.status).toBe(404);
    expect((await readJson(res)).error).toMatchObject({
      code: "ADAPTER_NOT_FOUND",
      message: expect.stringMatching(/sample/),
    });
  });

  it("400 for malformed JSON", async () => {
    const { app } = testApp();
    const res = await app.request("/query", postJson("{ nope"));
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.code).toBe("VALIDATION_ERROR");
  });

  it("413 for bodies over 1 MB", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson({ query: "q", adapterId: "sample", pad: "x".repeat(1_100_000) }),
    );
    expect(res.status).toBe(413);
    expect((await readJson(res)).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("TC-API-010 adapter connect failures map to 502 with a hint", () => {
  it("returns ADAPTER_CONNECT_FAILED for a missing store file", async () => {
    const { app } = testApp(
      {},
      { adapters: [{ id: "broken", kind: "in-memory", options: { path: "nope.json" } }] },
    );
    const res = await app.request("/query", postJson({ query: "q", adapterId: "broken" }));
    expect(res.status).toBe(502);
    expect((await readJson(res)).error).toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/nope\.json/),
    });
  });
});

describe("TC-API-011 GET /adapters lists adapters with redacted options", () => {
  it("redacts secret-looking option values", async () => {
    const { app } = testApp(
      {},
      {
        adapters: [
          {
            id: "sample",
            kind: "in-memory",
            options: { path: "fixtures/sample.json" },
            embeddingProvider: "fake:256",
          },
          { id: "sb", kind: "supabase", options: { url: "https://x.supabase.co", key: CANARY } },
        ],
      },
    );
    const res = await app.request("/adapters");
    const text = await res.text();
    expect(text).not.toContain(CANARY);
    const { adapters } = JSON.parse(text);
    expect(adapters[1]).toMatchObject({
      id: "sb",
      kind: "supabase",
      status: "unconnected",
      options: { url: "https://x.supabase.co", key: "sk-…c2d0" },
    });
    expect(adapters[0].options).toEqual({ path: "fixtures/sample.json" });
  });

  it("shows capabilities once connected", async () => {
    const { app } = testApp();
    await app.request("/query", postJson({ query: "q?", adapterId: "sample" }));
    const { adapters } = await readJson(await app.request("/adapters"));
    expect(adapters[0]).toMatchObject({
      status: "connected",
      capabilities: { nativeMetric: "cosine_similarity", embeddingDimensions: 256 },
    });
  });
});

describe("TC-API-012 POST /adapters/:id/connect reports success and failure", () => {
  it("connects a reachable in-memory adapter and returns its capabilities", async () => {
    const { app } = testApp();
    const res = await app.request("/adapters/sample/connect", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      adapter: {
        id: "sample",
        kind: "in-memory",
        status: "connected",
        name: "In-memory JSON",
        capabilities: { nativeMetric: "cosine_similarity", supportsRejected: true },
        options: { path: "fixtures/sample.json" },
      },
    });
  });

  it("returns 502 ADAPTER_CONNECT_FAILED naming host:port for an unreachable Chroma", async () => {
    const port = await unusedPort();
    const { app } = testApp(
      {},
      {
        adapters: [
          {
            id: "chroma",
            kind: "chroma",
            options: { url: `http://127.0.0.1:${port}`, collection: "docs" },
          },
        ],
      },
    );
    const res = await app.request("/adapters/chroma/connect", { method: "POST" });
    expect(res.status).toBe(502);
    const { error } = await readJson(res);
    expect(error).toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringContaining(`127.0.0.1:${port}`),
      hint: expect.stringMatching(/chroma run/),
      requestId: expect.any(String),
    });
    const { adapters } = await readJson(await app.request("/adapters"));
    expect(adapters[0]).toMatchObject({ id: "chroma", status: "error", error: error.message });
  });

  it("returns 404 for an unknown adapter id", async () => {
    const { app } = testApp();
    const res = await app.request("/adapters/nope/connect", { method: "POST" });
    expect(res.status).toBe(404);
    expect((await readJson(res)).error.code).toBe("ADAPTER_NOT_FOUND");
  });

  it("reconnects an already connected adapter", async () => {
    const { app } = testApp();
    await app.request("/adapters/sample/connect", { method: "POST" });
    const res = await app.request("/adapters/sample/connect", { method: "POST" });
    expect(res.status).toBe(200);
    expect((await readJson(res)).adapter.status).toBe("connected");
  });
});

describe("TC-API-013 GET /config/defaults returns the UI's initial state", () => {
  it("returns template, topK, threshold and model", async () => {
    const { app } = testApp();
    const defaults = await readJson(await app.request("/config/defaults"));
    expect(defaults).toMatchObject({
      topK: 5,
      threshold: 0.7,
      model: "claude-sonnet-5-5",
      chunkOrdering: "score",
      generationEnabled: true,
    });
    expect(defaults.systemPromptTemplate).toContain("{{chunks}}");
  });
});

describe("TC-GEN-006 missing API key yields a retrieval-only payload", () => {
  it("returns 200 with chunks, prompt and a generation error", async () => {
    const { app } = testApp(
      { RPI_TEST_MODE: "0" },
      {
        adapters: [
          {
            id: "sample",
            kind: "in-memory",
            options: { path: "fixtures/sample.json" },
            embeddingProvider: "fake:256",
          },
        ],
      },
    );
    const res = await app.request(
      "/query",
      postJson({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
    );
    expect(res.status).toBe(200);
    const payload = await readJson(res);
    expect(payload.retrievedChunks.length).toBeGreaterThan(0);
    expect(payload.prompt.fullPrompt).toContain("[Source: instruments/spectrograph.md]");
    expect(payload.response.error).toMatchObject({
      code: "GENERATION_FAILED",
      hint: expect.stringMatching(/ANTHROPIC_API_KEY/),
    });
  });
});

describe("CORS only allows the local web origins", () => {
  it("allows the Vite dev origin and not others", async () => {
    const { app } = testApp();
    const preflight = (origin: string) =>
      app.request("/query", {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "POST" },
      });
    expect(
      (await preflight("http://localhost:5173")).headers.get("access-control-allow-origin"),
    ).toBe("http://localhost:5173");
    expect(
      (await preflight("https://evil.example")).headers.get("access-control-allow-origin"),
    ).toBeNull();
  });
});

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

describe("TC-ATT-013 test mode attributes answers offline", () => {
  it("attributes the grounded sample answer to the quoted chunk", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
    );
    const payload = InspectionPayloadSchema.parse(await readJson(res));
    expect(payload.response.attributionStatus).toBe("complete");
    expect(payload.response.attribution[0]).toMatchObject({
      chunkId: payload.prompt.includedChunkIds[0],
      method: "substring",
    });
  });

  it("answers the ungrounded demo query from model knowledge, despite a relevant chunk", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson({ query: UNGROUNDED_QUERY, adapterId: "sample" }),
    );
    const payload = InspectionPayloadSchema.parse(await readJson(res));
    expect(payload.prompt.includedChunkIds.length).toBeGreaterThan(0);
    expect(payload.response.attribution.length).toBeGreaterThanOrEqual(3);
    expect(payload.response.attributionStatus).toBe("complete");
    expect(summariseAttribution(payload.response.attribution).attributed).toBe(0);
    expect(payload.metadata.warnings).toEqual([]);
  });
});

describe("TC-ADP-024 file-directory adapter through the API, with cache stats in /adapters", () => {
  it("queries a folder of documents and reports embedding cache use", async () => {
    const root = await mkdtemp(join(tmpdir(), "rpi-api-docs-"));
    await writeFile(
      join(root, "returns.md"),
      "Returns are accepted within 30 days of delivery. Items must be unused, in their original packaging.",
    );
    const cacheDir = await mkdtemp(join(tmpdir(), "rpi-api-cache-"));
    const { app } = testApp(
      { RPI_CACHE_DIR: cacheDir },
      { adapters: [{ id: "docs", kind: "file-directory", options: { root } }] },
    );
    const res = await app.request(
      "/query",
      postJson({ query: "How long do returns take?", adapterId: "docs" }),
    );
    expect(res.status).toBe(200);
    const payload = await readJson(res);
    expect(payload.retrievedChunks[0]).toMatchObject({ id: "returns.md#0", source: "returns.md" });

    const adapters = await readJson(await app.request("/adapters"));
    expect(adapters.adapters[0]).toMatchObject({
      id: "docs",
      kind: "file-directory",
      status: "connected",
    });
    expect(adapters.embeddingCache).toMatchObject({ misses: 1, entries: 1 });
    expect(adapters.embeddingCache.bytes).toBeGreaterThan(0);
  });
});

describe("TC-PRM-021 POST /tokens/count returns Claude's exact input token count", () => {
  const prompt = { system: "Answer from the context.", user: "<context>…</context>\n\nq?" };

  it("sends the system and user text verbatim to count_tokens", async () => {
    const { config, runtime } = testApp();
    const transport = claudeFixtureFetch(Response.json({ input_tokens: 1342 }));
    const claude = new ClaudeClient({ apiKey: "k", fetch: transport.fetch, maxRetries: 0 });
    const app = createApp({ config, ...runtime, claude });
    const res = await app.request("/tokens/count", postJson(prompt));
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ inputTokens: 1342, model: config.model });
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]!.url).toMatch(/\/v1\/messages\/count_tokens$/);
    expect(transport.requests[0]!.body).toEqual({
      model: config.model,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
    });
  });

  it("counts for the requested model", async () => {
    const { config, runtime } = testApp();
    const transport = claudeFixtureFetch(Response.json({ input_tokens: 9 }));
    const claude = new ClaudeClient({ apiKey: "k", fetch: transport.fetch, maxRetries: 0 });
    const app = createApp({ config, ...runtime, claude });
    await app.request("/tokens/count", postJson({ ...prompt, model: "claude-opus-5-5" }));
    expect(transport.requests[0]!.body.model).toBe("claude-opus-5-5");
  });

  it("rejects a body without system or user text", async () => {
    const { app } = testApp();
    const res = await app.request("/tokens/count", postJson({ user: "q?" }));
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("returns 502 with a hint when no API key is configured", async () => {
    const { config, runtime } = testApp();
    const app = createApp({ config, ...runtime, claude: new ClaudeClient({}) });
    const res = await app.request("/tokens/count", postJson(prompt));
    expect(res.status).toBe(502);
    expect(await readJson(res)).toMatchObject({
      error: { code: "GENERATION_FAILED", hint: expect.stringMatching(/ANTHROPIC_API_KEY/) },
    });
  });

  it("is answered offline in test mode", async () => {
    const { app } = testApp();
    const body = await readJson(await app.request("/tokens/count", postJson(prompt)));
    expect(body.inputTokens).toBeGreaterThan(0);
  });
});

describe("TC-RMT-003 budgetTokens is validated and refused for threshold-selecting adapters", () => {
  const query = { query: "What value of the Hubble constant should I use?", adapterId: "sample" };

  it.each([0, 1.5, 40_000])("400 naming budgetTokens for %s", async (budgetTokens) => {
    const res = await testApp().app.request("/query", postJson({ ...query, budgetTokens }));
    expect(res.status).toBe(400);
    const { error } = await readJson(res);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(error.details)).toContain("budgetTokens");
  });

  it("400 saying the adapter selects by threshold, on both endpoints", async () => {
    for (const path of ["/query", "/query/stream"]) {
      const res = await testApp().app.request(path, postJson({ ...query, budgetTokens: 600 }));
      const text = await res.text();
      expect(text).toContain("VALIDATION_ERROR");
      expect(text).toMatch(/budgetTokens.*"sample".*selects by threshold/);
      if (path === "/query") expect(res.status).toBe(400);
    }
  });

  it("a run without a budget echoes none", async () => {
    const res = await testApp().app.request("/query", postJson(query));
    expect((await readJson(res)).request).not.toHaveProperty("budgetTokens");
  });
});
