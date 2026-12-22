import { GenerationError } from "@rpi/shared";
import type { ResolvedQueryRequest, RetrievedChunk } from "@rpi/shared";
import { claudeFixtureFetch, claudeStreamResponse, claudeToolResponse } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import {
  ClaudeClient,
  ClaudeGenerationProvider,
  OpenAiChatProvider,
  createGenerationProvider,
  runInspection,
} from "../../src";
import type {
  GenerateResult,
  GenerationProvider,
  StructuredCaller,
  VectorStoreAdapter,
} from "../../src";

describe("TC-LGN-001 GenerationProvider interface and GenerateResult shape", () => {
  it("returns text, model, tokens, stop reason, warnings and optional timings", async () => {
    const stub: GenerationProvider = {
      id: "stub:model",
      configured: true,
      endpointClass: "loopback",
      generate: async () => ({
        text: "answer",
        model: "model",
        inputTokens: 10,
        outputTokens: 2,
        stopReason: "end_turn",
        warnings: [],
        timings: { predictedPerSecond: 3.1, source: "llama.cpp-timings" },
      }),
    };
    const result: GenerateResult = await stub.generate({
      system: "s",
      user: "u",
      model: "model",
      maxTokens: 16,
    });
    expect(Object.keys(result).sort()).toEqual(
      ["inputTokens", "model", "outputTokens", "stopReason", "text", "timings", "warnings"].sort(),
    );
    expect(stub.structured).toBeUndefined();
    expect(stub.tokenCounter).toBeUndefined();
  });

  it("folds Claude's ToolCaller in as an optional StructuredCaller", async () => {
    const { fetch, requests } = claudeFixtureFetch(
      claudeToolResponse("record_attributions", { attributions: [] }),
    );
    const provider = new ClaudeGenerationProvider(
      new ClaudeClient({ apiKey: "sk-ant-test", fetch }),
      "claude-sonnet-5-5",
    );
    const structured: StructuredCaller | undefined = provider.structured;
    expect(structured?.kind).toBe("anthropic-tool");
    const tool = {
      name: "record_attributions",
      description: "Record attributions",
      input_schema: { type: "object" as const, properties: {} },
    };
    const out = await structured!.call({
      system: "s",
      user: "u",
      model: "claude-haiku-5-5",
      maxTokens: 64,
      tool,
    });
    expect(out).toEqual({ output: { attributions: [] }, stopReason: "tool_use" });
    expect(requests[0]!.body.tools).toEqual([{ ...tool, strict: true }]);
  });
});

describe("TC-LGN-002 factory resolves claude and openai-chat ids, and a bare model id", () => {
  const claude = new ClaudeClient({ apiKey: "sk-ant-test" });
  const settings = {
    claude,
    openaiChat: { baseURL: "http://127.0.0.1:7070/v1" },
  };

  it("constructs the Claude provider from a claude: id", () => {
    const provider = createGenerationProvider("claude:claude-sonnet-5-5", settings);
    expect(provider).toBeInstanceOf(ClaudeGenerationProvider);
    expect(provider.id).toBe("claude:claude-sonnet-5-5");
    expect(provider.endpointClass).toBe("public");
    expect(provider.configured).toBe(true);
  });

  it("constructs the OpenAI-compatible provider from an openai-chat: id", () => {
    const provider = createGenerationProvider("openai-chat:qwen3.5-4b", settings);
    expect(provider).toBeInstanceOf(OpenAiChatProvider);
    expect(provider.id).toBe("openai-chat:qwen3.5-4b");
    expect(provider.endpointClass).toBe("loopback");
  });

  it("resolves a bare model id to the Claude provider, as in release 0.1.0", () => {
    const provider = createGenerationProvider("claude-sonnet-5-5", settings);
    expect(provider).toBeInstanceOf(ClaudeGenerationProvider);
    expect(provider.id).toBe("claude:claude-sonnet-5-5");
  });

  it("throws for an unknown id, listing the supported ids", () => {
    const error = (() => {
      try {
        createGenerationProvider("bogus:x", settings);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as Error).message).toMatch(/bogus:x/);
    expect((error as Error).message).toMatch(/claude:<model>/);
    expect((error as Error).message).toMatch(/openai-chat:<model>/);
  });

  it("refuses an openai-chat id when that provider is not configured", () => {
    expect(() => createGenerationProvider("openai-chat:qwen3.5-4b", { claude })).toThrow(
      /openai-chat is not configured/,
    );
  });
});

describe("TC-LGN-003 Claude path unchanged through the abstraction", () => {
  const texts = [
    "Returns are accepted within 30 days of delivery for a full refund.",
    "Express shipping delivers the next working day if you order before 2pm.",
  ];
  const retrieved: RetrievedChunk[] = texts.map((text, i) => ({
    id: `doc${i}`,
    text,
    score: 0.9 - i * 0.05,
    rawScore: 0.9 - i * 0.05,
    rawMetric: "cosine_similarity",
    rank: i + 1,
    source: `policies/doc${i}.md`,
    metadata: {},
    rejected: false,
  }));
  const adapter: VectorStoreAdapter = {
    name: "Fixture store",
    kind: "in-memory",
    connect: async () => {},
    capabilities: () => ({
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
    }),
    search: async () => retrieved,
  };
  const request: ResolvedQueryRequest = {
    adapterId: "fixture",
    topK: 5,
    threshold: 0.7,
    systemPromptTemplate: "Answer from the context.\n{{chunks}}",
    model: "claude-sonnet-5-5",
    maxTokens: 512,
    chunkOrdering: "score",
    attribution: { enabled: true, llmPass: "auto" },
  };
  const answer = "Returns are accepted within 30 days of delivery. Refunds are generous.";
  const transport = () =>
    claudeFixtureFetch(
      claudeStreamResponse({ deltas: [answer] }),
      claudeToolResponse("record_attributions", { attributions: [] }),
    );

  async function run(wrap: boolean) {
    const { fetch, requests } = transport();
    const client = new ClaudeClient({ apiKey: "sk-ant-test", fetch });
    let now = 0;
    const payload = await runInspection(
      {
        getAdapter: async () => adapter,
        ...(wrap
          ? { generation: new ClaudeGenerationProvider(client, "claude-sonnet-5-5") }
          : { claude: client }),
        attribution: { model: "claude-haiku-5-5" },
        clock: () => (now += 5),
        newId: () => "run-1",
        now: () => new Date("2026-12-22T10:00:00Z"),
      },
      { query: "How do returns work?", ...request },
    );
    return { payload, requests };
  }

  it("sends the same requests and returns the same payload, plus the provider it used", async () => {
    const before = await run(false);
    const after = await run(true);
    expect(after.requests.map((r) => [r.url, r.body])).toEqual(
      before.requests.map((r) => [r.url, r.body]),
    );
    expect(before.payload.metadata.generation).toBeUndefined();
    const { generation, ...metadata } = after.payload.metadata;
    expect(generation).toEqual({ providerId: "claude:claude-sonnet-5-5", endpointClass: "public" });
    expect({ ...after.payload, metadata }).toEqual(before.payload);
  });
});
