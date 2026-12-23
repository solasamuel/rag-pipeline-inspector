import { estimateTokens } from "@rpi/shared";
import type { ResolvedQueryRequest, RetrievedChunk } from "@rpi/shared";
import { createFakeOpenAiChat, fakeTokenise } from "@rpi/testing";
import type { FakeOpenAiChatOptions } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { OpenAiChatProvider, runInspection } from "../../src";
import type { VectorStoreAdapter } from "../../src";

const BASE = "http://127.0.0.1:7070/v1";
const prompt = {
  system: "Answer from the context only.",
  user: "<context>\n[1] Dome flats are taken at dusk.\n</context>\n\nWhen are dome flats taken?",
  model: "openai-chat:qwen3.5-4b",
};

function provider(options: FakeOpenAiChatOptions = {}, contextWindow?: number) {
  const fake = createFakeOpenAiChat(options);
  const chat = new OpenAiChatProvider(
    {
      baseURL: BASE,
      fetch: fake.fetch,
      traceHeader: "x-trace",
      ...(contextWindow ? { contextWindow } : {}),
    },
    "qwen3.5-4b",
  );
  return { fake, chat };
}

describe("TC-LGN-013 the provider tokeniser's count is used and labelled with its source", () => {
  it("counts system and user with POST /tokenize and reports it as not exact", async () => {
    const { fake, chat } = provider();
    expect(chat.tokenCounter.source).toBe("provider-tokeniser");
    const figure = await chat.tokenCounter.count(prompt);
    expect(figure).toEqual({
      tokens: fakeTokenise(`${prompt.system}\n${prompt.user}`).length,
      source: "provider-tokeniser",
      exact: false,
    });
    const call = fake.requests.find((r) => r.path === "/tokenize")!;
    expect(call.body).toEqual({ content: `${prompt.system}\n${prompt.user}`, with_pieces: false });
  });
});

describe("TC-LGN-014 context window read from /props n_ctx", () => {
  it("uses default_generation_settings.n_ctx over the configured window", async () => {
    const { chat } = provider({ nCtx: 8192 }, 4096);
    expect(await chat.contextWindow()).toEqual({ tokens: 8192, source: "props" });
  });
});

describe("TC-LGN-015 fallback to the estimate when the tokeniser or /props is absent", () => {
  it("falls back to the shared estimate, labelled estimate", async () => {
    const { chat } = provider({ tokenize: false });
    expect(await chat.tokenCounter.count(prompt)).toEqual({
      tokens: estimateTokens(`${prompt.system}\n${prompt.user}`),
      source: "estimate",
      exact: false,
    });
  });

  it("falls back to the configured window, and to none without one, never failing", async () => {
    expect(await provider({ nCtx: null }, 4096).chat.contextWindow()).toEqual({
      tokens: 4096,
      source: "config",
    });
    expect(await provider({ nCtx: null }).chat.contextWindow()).toBeUndefined();
  });

  it("falls back when the server cannot be reached", async () => {
    const { fake, chat } = provider({}, 2048);
    fake.setFault({ kind: "refused" });
    expect((await chat.tokenCounter.count(prompt)).source).toBe("estimate");
    expect(await chat.contextWindow()).toEqual({ tokens: 2048, source: "config" });
  });
});

describe("TC-LGN-016 a prompt over the context window is refused before sending", () => {
  const chunk: RetrievedChunk = {
    id: "c1",
    text: "Dome flats are taken at dusk with the dome lamp on and the telescope at zenith.",
    score: 0.9,
    rawScore: 0.9,
    rawMetric: "cosine_similarity",
    rank: 1,
    source: "flats.md",
    metadata: {},
    rejected: false,
  };
  const adapter: VectorStoreAdapter = {
    name: "Fixture",
    kind: "in-memory",
    connect: async () => {},
    capabilities: () => ({
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 10,
    }),
    search: async () => [chunk],
  };
  const request: ResolvedQueryRequest & { query: string } = {
    query: "When are dome flats taken?",
    adapterId: "fixture",
    topK: 5,
    threshold: 0.5,
    systemPromptTemplate: "Answer from the context.\n{{chunks}}",
    model: "openai-chat:qwen3.5-4b",
    maxTokens: 64,
    chunkOrdering: "score",
    attribution: { enabled: false, llmPass: "never" },
  };
  const run = (nCtx: number) => {
    const { fake, chat } = provider({ nCtx });
    return runInspection({ getAdapter: async () => adapter, generation: chat }, request).then(
      (payload) => ({ payload, fake }),
    );
  };
  const counted = (payload: Awaited<ReturnType<typeof run>>["payload"]) =>
    fakeTokenise(`${payload.prompt.systemPrompt}\n${payload.prompt.userMessage}`).length;

  it("refuses fail-soft, naming the count, the window and their sources", async () => {
    const { payload, fake } = await run(10);
    const tokens = counted(payload);
    expect(payload.response.error).toMatchObject({ code: "GENERATION_FAILED" });
    expect(payload.response.error!.message).toBe(
      `The prompt is ${tokens} tokens (server tokeniser), over the ${10}-token context window (server /props): it was not sent`,
    );
    expect(payload.retrievedChunks).toHaveLength(1);
    expect(payload.prompt.fullPrompt).toContain(chunk.text);
    expect(fake.requests.filter((r) => r.path === "/v1/chat/completions")).toHaveLength(0);
    expect(payload.metadata.generation).toMatchObject({
      contextWindow: { tokens: 10, source: "props" },
      promptTokens: { tokens, source: "provider-tokeniser", exact: false },
    });
  });

  it("runs with a warning when prompt plus maxTokens exceeds the window", async () => {
    const probe = await run(10_000);
    const tokens = counted(probe.payload);
    const { payload, fake } = await run(tokens + 10);
    expect(payload.response.error).toBeUndefined();
    expect(fake.requests.filter((r) => r.path === "/v1/chat/completions")).toHaveLength(1);
    expect(payload.metadata.warnings).toContain(
      `The prompt (${tokens} tokens) plus maxTokens (64) exceeds the ${tokens + 10}-token context window; the answer may be cut short.`,
    );
  });

  it("sends the run id on the tokenise and props calls", async () => {
    const { payload, fake } = await run(10_000);
    for (const path of ["/tokenize", "/props", "/v1/chat/completions"]) {
      expect(fake.requests.find((r) => r.path === path)!.headers["x-trace"]).toBe(payload.id);
    }
  });
});
