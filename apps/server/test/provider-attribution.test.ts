import { createFakeOpenAiChat } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { createRuntime } from "../src/runtime";
import { postJson, readJson } from "./helpers";

function chatApp() {
  const fake = createFakeOpenAiChat({
    script: {
      deltas: ["The spectrograph is calibrated nightly."],
      structured: { attributions: [{ sentence: 1, chunk: 1, confidence: "medium" }] },
    },
  });
  const { config } = loadConfig({
    argv: [],
    env: { RPI_TEST_MODE: "1" },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) =>
      p.endsWith("rag-inspector.config.json")
        ? JSON.stringify({
            model: "openai-chat:qwen3.5-4b",
            generationProviders: { "openai-chat": { baseURL: "http://127.0.0.1:7070/v1" } },
          })
        : undefined,
  });
  const runtime = createRuntime(config, () => {}, { openaiChatFetch: fake.fetch });
  return { app: createApp({ config, ...runtime }), fake };
}

const structured = (fake: ReturnType<typeof createFakeOpenAiChat>) =>
  fake.requests.filter(
    (r) => r.path === "/v1/chat/completions" && (r.body as { stream?: boolean }).stream !== true,
  );

describe("TC-LGN-019 pass 2 off by default for a non-Claude provider, on request through the same provider", () => {
  it("echoes llmPass never as the default and sends no pass 2", async () => {
    const { app, fake } = chatApp();
    const payload = await readJson(
      await app.request(
        "/query",
        postJson({ query: "How do I calibrate the spectrograph?", adapterId: "sample" }),
      ),
    );
    expect(payload.request.attribution).toEqual({ enabled: true, llmPass: "never" });
    expect(structured(fake)).toHaveLength(0);
  });

  it("runs pass 2 on the chat provider, not on the Claude attribution model, when asked", async () => {
    const { app, fake } = chatApp();
    const payload = await readJson(
      await app.request(
        "/query",
        postJson({
          query: "How do I calibrate the spectrograph?",
          adapterId: "sample",
          attribution: { enabled: true, llmPass: "always" },
        }),
      ),
    );
    expect(structured(fake)).toHaveLength(1);
    expect((structured(fake)[0]!.body as { model: string }).model).toBe("qwen3.5-4b");
    expect(payload.response.attributionStatus).toBe("complete");
    expect(payload.metadata.warnings).toContain(
      "Attribution pass 2 was produced by a local model and may be unreliable",
    );
  });
});
