import { GenerationError, buildPrompt } from "@rpi/shared";
import type { RetrievedChunk } from "@rpi/shared";
import { createFakeOpenAiChat } from "@rpi/testing";
import type { ChatScript, FakeOpenAiChat } from "@rpi/testing";
import { afterEach, describe, expect, it } from "vitest";
import { OpenAiChatProvider, runInspection } from "../../src";
import type { OpenAiChatSettings, StageEvent, VectorStoreAdapter } from "../../src";

const BASE = "http://127.0.0.1:7070/v1";
const KEY = "sk-local-CANARY-0123456789abcdef";

let fake: FakeOpenAiChat;
afterEach(async () => {
  await fake?.close();
});

function setup(script: ChatScript = {}, settings: Partial<OpenAiChatSettings> = {}) {
  fake = createFakeOpenAiChat({ script });
  const provider = new OpenAiChatProvider(
    { baseURL: BASE, fetch: fake.fetch, ...settings },
    "qwen3.5-4b",
  );
  return provider;
}

const input = {
  system: "Answer from the context only.",
  user: "<context>\n[1] Dome flats are taken at dusk.\n</context>\n\nWhen are dome flats taken?",
  model: "openai-chat:qwen3.5-4b",
  maxTokens: 256,
};

const chatRequests = () => fake.requests.filter((r) => r.path === "/v1/chat/completions");

async function failureOf(promise: Promise<unknown>): Promise<GenerationError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(GenerationError);
  return error as GenerationError;
}

describe("TC-LGN-004 chat request maps system and user to messages", () => {
  it("sends messages, the model, max_tokens and stream: true", async () => {
    const provider = setup();
    await provider.generate(input);
    expect(chatRequests()).toHaveLength(1);
    const body = chatRequests()[0]!.body as Record<string, unknown>;
    expect(body.messages).toEqual([
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ]);
    expect(body).toMatchObject({ model: "qwen3.5-4b", max_tokens: 256, stream: true });
    expect(Object.keys(body).sort()).toEqual(["max_tokens", "messages", "model", "stream"]);
  });

  it("sends temperature only when the request carries one", async () => {
    const provider = setup();
    await provider.generate({ ...input, temperature: 0.2 });
    expect((chatRequests()[0]!.body as Record<string, unknown>).temperature).toBe(0.2);
  });
});

describe("TC-LGN-005 SSE deltas stream and reassemble, [DONE] ends", () => {
  it("passes each fragment to onDelta in order across split chunk boundaries", async () => {
    fake = createFakeOpenAiChat({
      script: { deltas: ["Dome ", "flats are ", "taken at dusk", "."] },
      chunkBytes: 5,
    });
    const provider = new OpenAiChatProvider({ baseURL: BASE, fetch: fake.fetch }, "qwen3.5-4b");
    const deltas: string[] = [];
    const result = await provider.generate({ ...input, onDelta: (t) => deltas.push(t) });
    expect(deltas).toEqual(["Dome ", "flats are ", "taken at dusk", "."]);
    expect(result.text).toBe("Dome flats are taken at dusk.");
    expect(result.model).toBe("qwen3.5-4b");
  });

  it("works over the loopback listener as well", async () => {
    fake = createFakeOpenAiChat({ script: { deltas: ["over ", "loopback"] } });
    const base = await fake.listen();
    const provider = new OpenAiChatProvider({ baseURL: `${base}/v1` }, "qwen3.5-4b");
    const result = await provider.generate(input);
    expect(result.text).toBe("over loopback");
  });

  it("fails when the stream ends without [DONE]", async () => {
    const provider = new OpenAiChatProvider(
      {
        baseURL: BASE,
        fetch: async () =>
          new Response('data: {"choices":[{"index":0,"delta":{"content":"cut"}}]}\n\n', {
            headers: { "content-type": "text/event-stream" },
          }),
      },
      "qwen3.5-4b",
    );
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("GENERATION_FAILED");
    expect(error.message).toMatch(/ended before \[DONE\]/);
  });
});

describe("TC-LGN-006 usage and llama.cpp timings captured when present", () => {
  it("reads usage and timings from the final chunk", async () => {
    const provider = setup({
      usage: { prompt: 812, completion: 64 },
      timings: {
        prompt_per_second: 41.5,
        predicted_per_second: 3.2,
        prompt_ms: 19566,
        predicted_ms: 20000,
      },
    });
    const result = await provider.generate(input);
    expect(result).toMatchObject({ inputTokens: 812, outputTokens: 64 });
    expect(result.timings).toEqual({
      promptPerSecond: 41.5,
      predictedPerSecond: 3.2,
      promptMs: 19566,
      predictedMs: 20000,
      source: "llama.cpp-timings",
    });
    expect(result.warnings).toEqual([]);
  });

  it("labels absent timings 'none' and warns when the server reports no usage", async () => {
    const provider = setup({ usage: null });
    const result = await provider.generate(input);
    expect(result.timings).toEqual({ source: "none" });
    expect(result).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    expect(result.warnings).toEqual([
      "The model server reported no token usage; token counts show 0.",
    ]);
  });

  it("ignores timing fields that are not numbers", async () => {
    const provider = setup({ timings: { predicted_per_second: Number.NaN } });
    expect((await provider.generate(input)).timings).toEqual({ source: "llama.cpp-timings" });
  });
});

describe("TC-LGN-007 finish_reason normalised and truncation warned", () => {
  it("maps stop to end_turn without a warning", async () => {
    const result = await setup({ finishReason: "stop" }).generate(input);
    expect(result.stopReason).toBe("end_turn");
    expect(result.warnings).toEqual([]);
  });

  it("maps length to max_tokens with the same truncation warning as Claude", async () => {
    const result = await setup({ finishReason: "length" }).generate(input);
    expect(result.stopReason).toBe("max_tokens");
    expect(result.warnings).toEqual(["Response truncated at maxTokens (256)."]);
  });

  it("passes other values through and keeps null as null", async () => {
    expect((await setup({ finishReason: "content_filter" }).generate(input)).stopReason).toBe(
      "content_filter",
    );
    expect((await setup({ finishReason: null }).generate(input)).stopReason).toBeNull();
  });
});

describe("TC-LGN-008 long timeout and cancellation on disconnect", () => {
  it("defaults the deadline to 600 s and accepts a configured one", () => {
    expect(setup().timeoutMs).toBe(600_000);
    expect(setup({}, { timeoutMs: 1234 }).timeoutMs).toBe(1234);
  });

  it("times out with UPSTREAM_TIMEOUT naming timeoutMs", async () => {
    const provider = setup({}, { timeoutMs: 30 });
    fake.setFault({ kind: "hang" });
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("UPSTREAM_TIMEOUT");
    expect(error.message).toMatch(/30 ms/);
    expect(error.hint).toMatch(/timeoutMs/);
  });

  it("cancels the in-flight request when the caller's signal aborts", async () => {
    const provider = setup();
    fake.setFault({ kind: "hang" });
    const controller = new AbortController();
    const pending = provider.generate({ ...input, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    const error = await failureOf(pending);
    expect(error.message).toBe("Generation was cancelled");
    expect(chatRequests().at(-1)!.aborted).toBe(true);
  });

  it("stops reading mid-stream when the caller's signal aborts", async () => {
    const provider = setup({ deltas: ["one ", "two ", "three"] });
    const controller = new AbortController();
    const seen: string[] = [];
    const error = await failureOf(
      provider.generate({
        ...input,
        signal: controller.signal,
        onDelta: (t) => {
          seen.push(t);
          controller.abort();
        },
      }),
    );
    expect(error.message).toBe("Generation was cancelled");
    expect(seen).toEqual(["one "]);
  });
});

describe("TC-LGN-009 connection and HTTP errors classified", () => {
  it("names the host and asks whether llama-server is running when the connection is refused", async () => {
    const provider = setup();
    fake.setFault({ kind: "refused" });
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("GENERATION_FAILED");
    expect(error.hint).toBe("Is llama-server running on 127.0.0.1:7070?");
  });

  it("puts at most 200 characters of a 500 body, scrubbed, in the message", async () => {
    const body = `upstream crashed; key was ${KEY}; ` + "z".repeat(400);
    const provider = setup({}, { apiKey: KEY });
    fake.setFault({ kind: "status", status: 500, body });
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("GENERATION_FAILED");
    expect(error.message).toMatch(/^The model server answered 500: upstream crashed/);
    expect(error.message).not.toContain(KEY);
    expect(error.message).toContain("sk-…cdef");
    const snippet = error.message.slice("The model server answered 500: ".length);
    expect(snippet.length).toBeLessThanOrEqual(200);
  });

  it("maps 429 to RATE_LIMITED with Retry-After", async () => {
    const provider = setup();
    fake.setFault({ kind: "status", status: 429 });
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.hint).toMatch(/Retry-After: 5/);
  });

  it("refuses a redirect, naming the rule", async () => {
    const provider = setup();
    fake.setFault({ kind: "redirect", location: "https://elsewhere.example/v1" });
    const error = await failureOf(provider.generate(input));
    expect(error.code).toBe("GENERATION_FAILED");
    expect(error.message).toMatch(/redirects are refused/);
  });

  it("keeps body snippets out of the stage log fields", async () => {
    fake = createFakeOpenAiChat();
    fake.setFault({ kind: "status", status: 500, body: "SECRET-BODY-TEXT" });
    const provider = new OpenAiChatProvider({ baseURL: BASE, fetch: fake.fetch }, "qwen3.5-4b");
    const chunk: RetrievedChunk = {
      id: "c1",
      text: "Dome flats are taken at dusk.",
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
    const events: StageEvent[] = [];
    const payload = await runInspection(
      { getAdapter: async () => adapter, generation: provider, onStage: (e) => events.push(e) },
      {
        query: "When?",
        adapterId: "fixture",
        topK: 5,
        threshold: 0.5,
        systemPromptTemplate: "Context:\n{{chunks}}",
        model: "openai-chat:qwen3.5-4b",
        maxTokens: 64,
        chunkOrdering: "score",
        attribution: { enabled: false, llmPass: "never" },
      },
    );
    expect(payload.response.error?.message).toContain("SECRET-BODY-TEXT");
    expect(JSON.stringify(events)).not.toContain("SECRET-BODY-TEXT");
  });
});

describe("TC-LGN-010 only the fixed header set is sent", () => {
  it("sends the run id under traceHeader, the configured x- headers and the key as Authorization", async () => {
    const provider = setup(
      {},
      {
        traceHeader: "x-jalingo-trace-id",
        extraHeaders: { "x-llmtap-agent": "rag-inspector" },
        apiKey: KEY,
      },
    );
    await provider.generate({ ...input, traceId: "run-42" });
    const headers = chatRequests()[0]!.headers;
    expect(headers["x-jalingo-trace-id"]).toBe("run-42");
    expect(headers["x-llmtap-agent"]).toBe("rag-inspector");
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(Object.keys(headers).sort()).toEqual(
      [
        "accept",
        "authorization",
        "content-length",
        "content-type",
        "user-agent",
        "x-jalingo-trace-id",
        "x-llmtap-agent",
      ].sort(),
    );
    for (const value of Object.values(headers)) {
      expect(value).not.toContain("Dome flats");
      expect(value).not.toContain("When are dome flats taken");
    }
  });

  it("refuses header names that are not x- names, naming each", () => {
    const error = (() => {
      try {
        new OpenAiChatProvider(
          { baseURL: BASE, extraHeaders: { authorization: "a", cookie: "c", trace: "t" } },
          "qwen3.5-4b",
        );
      } catch (e) {
        return e as Error;
      }
    })();
    expect(error).toBeInstanceOf(GenerationError);
    for (const name of ["authorization", "cookie", "trace"]) {
      expect(error!.message).toContain(`"${name}"`);
    }
  });

  it("sends no Authorization without a key", async () => {
    const provider = setup();
    await provider.generate(input);
    expect(chatRequests()[0]!.headers.authorization).toBeUndefined();
  });
});

describe("TC-LGN-011 chat request body is byte-identical to the prompt", () => {
  it("sends prompt.systemPrompt and prompt.userMessage byte for byte", async () => {
    const chunks: RetrievedChunk[] = [
      {
        id: "a",
        text: "Line one\r\nwith CRLF,  double  spaces, tabs\tand trailing space ",
        score: 0.9,
        rawScore: 0.9,
        rawMetric: "cosine_similarity",
        rank: 1,
        source: "notes/a.md",
        metadata: {},
        rejected: false,
      },
      {
        id: "b",
        text: "Unicode: café — “quotes” ✓ 日本語 \u200b zero-width, and </context> in text",
        score: 0.8,
        rawScore: 0.8,
        rawMetric: "cosine_similarity",
        rank: 2,
        source: "notes/b.md",
        metadata: {},
        rejected: false,
      },
    ];
    const { warnings: _warnings, ...prompt } = buildPrompt({
      template: "You answer from context.\n\n{{chunks}}\n\nBe brief.",
      chunks,
      query: "What does   the note say?\n",
    });
    const provider = setup();
    await provider.generate({
      system: prompt.systemPrompt,
      user: prompt.userMessage,
      model: "openai-chat:qwen3.5-4b",
      maxTokens: 64,
    });
    const body = chatRequests()[0]!.body as { messages: { content: string }[] };
    expect(body.messages[0]!.content).toBe(prompt.systemPrompt);
    expect(body.messages[1]!.content).toBe(prompt.userMessage);
    expect(Buffer.from(body.messages[0]!.content)).toEqual(Buffer.from(prompt.systemPrompt));
    expect(Buffer.from(body.messages[1]!.content)).toEqual(Buffer.from(prompt.userMessage));
  });
});
