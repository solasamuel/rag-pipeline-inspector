import { createFakeOpenAiChat, fakeTokenise } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { createRuntime } from "../src/runtime";
import { postJson, readJson } from "./helpers";

function chatApp(options: Parameters<typeof createFakeOpenAiChat>[0] = {}) {
  const fake = createFakeOpenAiChat(options);
  const { config } = loadConfig({
    argv: [],
    env: { RPI_TEST_MODE: "1" },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) =>
      p.endsWith("rag-inspector.config.json")
        ? JSON.stringify({
            model: "openai-chat:qwen3.5-4b",
            generationProviders: {
              "openai-chat": { baseURL: "http://127.0.0.1:7070/v1", contextWindow: 4096 },
            },
          })
        : undefined,
  });
  const runtime = createRuntime(config, () => {}, { openaiChatFetch: fake.fetch });
  return { app: createApp({ config, ...runtime }), fake };
}

describe("TC-LGN-013 POST /tokens/count uses the configured provider's counter", () => {
  it("returns the server tokeniser's figure with its source, the same as the run's", async () => {
    const { app } = chatApp({ nCtx: 8192 });
    const payload = await readJson(
      await app.request(
        "/query",
        postJson({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
      ),
    );
    const res = await app.request(
      "/tokens/count",
      postJson({ system: payload.prompt.systemPrompt, user: payload.prompt.userMessage }),
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const tokens = fakeTokenise(
      `${payload.prompt.systemPrompt}\n${payload.prompt.userMessage}`,
    ).length;
    expect(body).toEqual({
      inputTokens: tokens,
      model: "openai-chat:qwen3.5-4b",
      source: "provider-tokeniser",
      exact: false,
    });
    expect(payload.metadata.generation.promptTokens).toEqual({
      tokens,
      source: "provider-tokeniser",
      exact: false,
    });
    expect(payload.metadata.generation.contextWindow).toEqual({ tokens: 8192, source: "props" });
  });

  it("labels the estimate when the server has no tokeniser, and uses the configured window", async () => {
    const { app } = chatApp({ tokenize: false, nCtx: null });
    const body = await readJson(
      await app.request("/tokens/count", postJson({ system: "s", user: "one two three" })),
    );
    expect(body).toMatchObject({ source: "estimate", exact: false });
    const payload = await readJson(
      await app.request("/query", postJson({ query: "q?", adapterId: "sample" })),
    );
    expect(payload.metadata.generation.contextWindow).toEqual({ tokens: 4096, source: "config" });
    expect(payload.metadata.generation.promptTokens.source).toBe("estimate");
  });
});
