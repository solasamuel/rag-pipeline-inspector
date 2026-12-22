import { createFakeOpenAiChat } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { createRuntime } from "../src/runtime";
import { captureLogs, postJson, readJson } from "./helpers";

const CANARY = "sk-chat-CANARY-5f1e9a2b7c3d";
const BASE = "http://127.0.0.1:7070/v1";
const SPECTROGRAPH_QUERY = "How do I calibrate the spectrograph?";

const chatProvider = (extra: Record<string, unknown> = {}) => ({
  model: "openai-chat:qwen3.5-4b",
  generationProviders: { "openai-chat": { baseURL: BASE, ...extra } },
});

function load(file: Record<string, unknown>, env: Record<string, string> = {}) {
  return loadConfig({
    argv: [],
    env: { RPI_TEST_MODE: "1", ...env },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) => (p.endsWith("rag-inspector.config.json") ? JSON.stringify(file) : undefined),
  });
}

const startupError = (file: Record<string, unknown>, env: Record<string, string> = {}) => {
  try {
    load(file, env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error("expected start-up to fail");
};

function chatApp(file: Record<string, unknown>, env: Record<string, string> = {}) {
  const fake = createFakeOpenAiChat({ script: { deltas: ["Dome flats ", "at dusk."] } });
  const { config } = load(file, env);
  const runtime = createRuntime(config, () => {}, { openaiChatFetch: fake.fetch });
  const logs = captureLogs({ level: "info" });
  const app = createApp({ config, ...runtime, logger: logs.logger });
  return { app, fake, logs, config };
}

describe("TC-LGN-010 only the fixed header set is sent; the key comes from the environment", () => {
  it("stops start-up naming each refused header name", () => {
    const message = startupError(
      chatProvider({ extraHeaders: { authorization: "a", cookie: "c", trace: "t" } }),
    );
    for (const name of ["authorization", "cookie", "trace"]) {
      expect(message).toContain(`"${name}"`);
    }
    expect(message).toMatch(/x-\[a-z0-9-\]\{1,48\}/);
  });

  it("stops start-up for a trace header that is not an x- name", () => {
    expect(startupError(chatProvider({ traceHeader: "traceparent" }))).toContain('"traceparent"');
  });

  it("refuses a key in the config file", () => {
    expect(startupError(chatProvider({ apiKey: CANARY }))).toMatch(
      /generationProviders\.openai-chat.*apiKey/,
    );
  });

  it("refuses a key shorter than 16 characters at start-up", () => {
    expect(startupError(chatProvider(), { RPI_OPENAI_CHAT_API_KEY: "0123456789" })).toMatch(
      /RPI_OPENAI_CHAT_API_KEY must be at least 16 characters/,
    );
  });

  it("refuses an openai-chat model when that provider is not configured", () => {
    expect(startupError({ model: "openai-chat:qwen3.5-4b" })).toMatch(
      /model: openai-chat is not configured/,
    );
  });

  it("refuses a plain-http baseURL off loopback", () => {
    expect(
      startupError({
        model: "openai-chat:qwen3.5-4b",
        generationProviders: { "openai-chat": { baseURL: "http://192.168.1.20:7070/v1" } },
      }),
    ).toMatch(/generationProviders\.openai-chat\.baseURL/);
  });

  it("sends the run id, the configured x- header and the key, and masks the key everywhere", async () => {
    const { app, fake, logs } = chatApp(
      chatProvider({
        traceHeader: "x-jalingo-trace-id",
        extraHeaders: { "x-llmtap-agent": "rag-inspector" },
      }),
      { RPI_OPENAI_CHAT_API_KEY: CANARY },
    );
    const res = await app.request(
      "/query",
      postJson({ query: SPECTROGRAPH_QUERY, adapterId: "sample" }),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    const payload = JSON.parse(text);
    expect(payload.response.text).toBe("Dome flats at dusk.");
    expect(payload.metadata.generation).toMatchObject({
      providerId: "openai-chat:qwen3.5-4b",
      endpointClass: "loopback",
    });

    const chats = fake.requests.filter((r) => r.path === "/v1/chat/completions");
    expect(chats).toHaveLength(1);
    for (const request of fake.requests) {
      expect(request.headers["x-jalingo-trace-id"]).toBe(payload.id);
      expect(request.headers["x-llmtap-agent"]).toBe("rag-inspector");
      expect(request.headers.authorization).toBe(`Bearer ${CANARY}`);
      const optional = Object.keys(request.headers).filter(
        (n) => !["accept", "authorization", "content-type", "user-agent"].includes(n),
      );
      expect(optional.sort()).toEqual(["x-jalingo-trace-id", "x-llmtap-agent"]);
      for (const value of Object.values(request.headers)) {
        expect(value).not.toContain(SPECTROGRAPH_QUERY);
        expect(value).not.toContain("<context>");
      }
    }

    const adapters = await (await app.request("/adapters")).text();
    const health = await (await app.request("/health")).text();
    for (const out of [text, adapters, health, logs.text()]) expect(out).not.toContain(CANARY);
  });

  it("logs the provider id and endpoint class on the generation stage, and no content", async () => {
    const { app, logs } = chatApp(chatProvider());
    await app.request("/query", postJson({ query: SPECTROGRAPH_QUERY, adapterId: "sample" }));
    const end = logs.entries().find((e) => e.event === "stage_end" && e.stage === "generation");
    expect(end).toMatchObject({ provider: "openai-chat:qwen3.5-4b", endpointClass: "loopback" });
    expect(logs.text()).not.toContain(SPECTROGRAPH_QUERY);
    expect(logs.text()).not.toContain("Dome flats");
  });

  it("refuses a query naming a provider that is not configured", async () => {
    const { app } = chatApp({});
    const res = await app.request(
      "/query",
      postJson({ query: "q?", adapterId: "sample", model: "openai-chat:qwen3.5-4b" }),
    );
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        message: expect.stringMatching(/openai-chat is not configured/),
      },
    });
  });
});
