import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { createFakeOpenAiChat } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { main } from "../src/main";
import { createRuntime } from "../src/runtime";
import { postJson, readJson } from "./helpers";

const LOCAL_CHAT = {
  model: "openai-chat:qwen3.5-4b",
  generationProviders: { "openai-chat": { baseURL: "http://127.0.0.1:7070/v1" } },
};
const SAMPLE = {
  id: "sample",
  kind: "in-memory",
  options: { path: "fixtures/sample.json" },
  embeddingProvider: "fake:256",
};
const REMOTE = (url: string) => ({
  id: "vault",
  kind: "remote-pipeline",
  options: { url, profile: "jalingo-v1", tokenEnv: "VAULT_TOKEN" },
});

function load(
  file: Record<string, unknown>,
  env: Record<string, string> = {},
  argv: string[] = [],
) {
  return loadConfig({
    argv,
    env: { RPI_TEST_MODE: "1", VAULT_TOKEN: "vault-token-0123456789", ...env },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) => (p.endsWith("rag-inspector.config.json") ? JSON.stringify(file) : undefined),
  });
}

function startupError(file: Record<string, unknown>, env: Record<string, string> = {}) {
  try {
    load(file, env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error("expected start-up to fail");
}

function app(file: Record<string, unknown>, env: Record<string, string> = {}) {
  const fake = createFakeOpenAiChat({
    script: {
      deltas: ["Dome flats are taken at dusk."],
      structured: { attributions: [{ sentence: 1, chunk: 1, confidence: "high" }] },
    },
  });
  const claudeCalls: string[] = [];
  const { config } = load(file, env);
  const runtime = createRuntime(config, () => {}, {
    openaiChatFetch: fake.fetch,
    claudeFetch: async (input) => {
      claudeCalls.push(String(input));
      throw new Error("Claude must not be called");
    },
  });
  return { app: createApp({ config, ...runtime }), fake, claudeCalls, config };
}

describe("TC-LGN-020 local-only refuses a public generation endpoint", () => {
  it("stops start-up naming localOnly and the endpoint", () => {
    const message = startupError({
      localOnly: true,
      model: "openai-chat:qwen3.5-4b",
      generationProviders: { "openai-chat": { baseURL: "https://chat.example.com/v1" } },
      adapters: [SAMPLE],
    });
    expect(message).toMatch(/localOnly/);
    expect(message).toContain("chat.example.com");
  });

  it("stops start-up for the Claude API", () => {
    expect(startupError({ localOnly: true, adapters: [SAMPLE] })).toMatch(
      /localOnly.*claude:claude-sonnet-5-5.*Claude API/,
    );
  });

  it("refuses a per-request Claude model with 403 LOCAL_ONLY_VIOLATION and no upstream request", async () => {
    const {
      app: server,
      fake,
      claudeCalls,
    } = app({
      localOnly: true,
      ...LOCAL_CHAT,
      adapters: [SAMPLE],
    });
    for (const [path, body] of [
      ["/query", { query: "q?", adapterId: "sample", model: "claude-sonnet-5-5" }],
      ["/query/stream", { query: "q?", adapterId: "sample", model: "claude-sonnet-5-5" }],
      ["/tokens/count", { system: "s", user: "u", model: "claude-sonnet-5-5" }],
    ] as const) {
      const res = await server.request(path, postJson(body));
      expect(res.status, path).toBe(403);
      expect(await readJson(res)).toMatchObject({ error: { code: "LOCAL_ONLY_VIOLATION" } });
    }
    expect(fake.requests).toHaveLength(0);
    expect(claudeCalls).toHaveLength(0);
  });
});

describe("TC-LGN-021 local-only refuses a public embedding endpoint", () => {
  it("stops start-up naming localOnly and the provider", () => {
    const message = startupError({
      localOnly: true,
      ...LOCAL_CHAT,
      adapters: [SAMPLE, { id: "docs", kind: "file-directory", options: { root: "./docs" } }],
    });
    expect(message).toMatch(/localOnly/);
    expect(message).toContain('"docs"');
    expect(message).toContain("voyage:voyage-3.5");
  });

  it("accepts an OpenAI-compatible embedding endpoint on a private address", () => {
    expect(() =>
      load({
        localOnly: true,
        ...LOCAL_CHAT,
        openaiBaseUrl: "http://127.0.0.1:8081/v1",
        adapters: [
          {
            id: "docs",
            kind: "file-directory",
            options: { root: "./docs" },
            embeddingProvider: "openai:nomic-embed",
          },
        ],
      }),
    ).not.toThrow();
  });
});

describe("TC-LGN-022 local-only reported at /health and start-up", () => {
  it("reports localOnly, the active provider and each endpoint's class, and no URL", async () => {
    const { app: server } = app({
      localOnly: true,
      ...LOCAL_CHAT,
      privateHosts: ["vault.tailnet.ts.net"],
      adapters: [SAMPLE, REMOTE("https://vault.tailnet.ts.net")],
    });
    const text = await (await server.request("/health")).text();
    const health = JSON.parse(text);
    expect(health.localOnly).toBe(true);
    expect(health.generation).toEqual({
      providerId: "openai-chat:qwen3.5-4b",
      endpointClass: "loopback",
    });
    expect(health.endpoints).toEqual([
      { id: "openai-chat:qwen3.5-4b", role: "generation", endpointClass: "loopback" },
      { id: "vault", role: "retrieval", endpointClass: "private" },
    ]);
    expect(text).not.toContain("127.0.0.1:7070");
    expect(text).not.toContain("vault.tailnet.ts.net");
  });

  it("reports localOnly false by default", async () => {
    const { app: server } = app({});
    expect(JSON.parse(await (await server.request("/health")).text()).localOnly).toBe(false);
  });

  it("prints a start-up line when local-only is on", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rpi-local-"));
    const configPath = join(dir, "rag-inspector.config.json");
    const sample = new URL("../../../fixtures/sample.json", import.meta.url).pathname;
    await writeFile(
      configPath,
      JSON.stringify({ ...LOCAL_CHAT, adapters: [{ ...SAMPLE, options: { path: sample } }] }),
    );
    const out: string[] = [];
    const result = await main({
      argv: ["--local-only", "--port", "0", "--config", configPath],
      env: { RPI_TEST_MODE: "1" },
      cwd: dir,
      version: "9.8.7",
      out: (line) => out.push(line),
      err: () => {},
    });
    const server = result.server as Server | undefined;
    try {
      expect(server).toBeDefined();
      expect(out).toContain(
        "Local-only mode is on: generation openai-chat:qwen3.5-4b (loopback); nothing is sent to a public endpoint",
      );
    } finally {
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    }
  });
});

describe("TC-LGN-023 one definition for remote pipelines and stores; a listed private host is accepted", () => {
  it("stops start-up for a remote pipeline on an unlisted host name, naming the adapter", () => {
    const message = startupError({
      localOnly: true,
      ...LOCAL_CHAT,
      adapters: [SAMPLE, REMOTE("https://vault.tailnet.ts.net")],
    });
    expect(message).toMatch(/localOnly/);
    expect(message).toContain('"vault"');
  });

  it("starts once the host name is listed in privateHosts", () => {
    expect(() =>
      load({
        localOnly: true,
        ...LOCAL_CHAT,
        privateHosts: ["vault.tailnet.ts.net"],
        adapters: [SAMPLE, REMOTE("https://vault.tailnet.ts.net")],
      }),
    ).not.toThrow();
  });

  it("stops start-up for a Chroma or Supabase url on a public host, naming the adapter", () => {
    for (const adapter of [
      {
        id: "store",
        kind: "chroma",
        options: { url: "https://chroma.example.com", collection: "docs" },
        embeddingProvider: "fake:256",
      },
      {
        id: "store",
        kind: "supabase",
        options: { url: "https://abc.supabase.co", key: "sb_publishable_0123456789" },
        embeddingProvider: "fake:256",
      },
    ]) {
      const message = startupError({ localOnly: true, ...LOCAL_CHAT, adapters: [adapter] });
      expect(message).toMatch(/localOnly/);
      expect(message).toContain('"store"');
    }
  });

  it("turns local-only on from RPI_LOCAL_ONLY and from --local-only", () => {
    const file = { ...LOCAL_CHAT, adapters: [SAMPLE] };
    expect(load(file).config.localOnly).toBe(false);
    expect(load(file, { RPI_LOCAL_ONLY: "1" }).config.localOnly).toBe(true);
    expect(load(file, {}, ["--local-only"]).config.localOnly).toBe(true);
  });
});

describe("TC-LGN-024 a remote private pipeline generates on a private provider and nothing reaches Claude", () => {
  const file = { ...LOCAL_CHAT, adapters: [REMOTE("https://vault.tailnet.ts.net")] };

  it("generates and attributes on the local provider from the packed chunks", async () => {
    const { app: server, fake, claudeCalls } = app(file);
    const payload = await readJson(
      await server.request(
        "/query",
        postJson({
          query: "Who is the duty astronomer and how do I reach them?",
          adapterId: "vault",
          attribution: { enabled: true, llmPass: "always" },
        }),
      ),
    );
    expect(payload.response.skipped).toBeUndefined();
    expect(payload.response.text).toBe("Dome flats are taken at dusk.");
    expect(payload.metadata.generation).toMatchObject({
      providerId: "openai-chat:qwen3.5-4b",
      endpointClass: "loopback",
    });
    const chat = fake.requests.find(
      (r) => r.path === "/v1/chat/completions" && (r.body as { stream?: boolean }).stream,
    )!;
    const sent = (chat.body as { messages: { content: string }[] }).messages
      .map((m) => m.content)
      .join("\n");
    const packed = payload.retrievedChunks.filter((c: { rejected: boolean }) => !c.rejected);
    expect(packed.length).toBeGreaterThan(0);
    for (const c of packed) expect(sent).toContain(c.text);
    const pass2 = fake.requests.filter(
      (r) => r.path === "/v1/chat/completions" && !(r.body as { stream?: boolean }).stream,
    );
    expect(pass2).toHaveLength(1);
    expect(claudeCalls).toHaveLength(0);
  });

  it("skips a run whose model overrides to Claude, with nothing sent to Claude", async () => {
    const { app: server, claudeCalls } = app(file);
    const payload = await readJson(
      await server.request(
        "/query",
        postJson({
          query: "Who is the duty astronomer and how do I reach them?",
          adapterId: "vault",
          model: "claude-sonnet-5-5",
        }),
      ),
    );
    expect(payload.response.skipped).toEqual({ reason: "provider_not_private" });
    expect(claudeCalls).toHaveLength(0);
  });
});
