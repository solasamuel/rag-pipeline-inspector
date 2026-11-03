import {
  AdapterError,
  GenerationError,
  InspectionPayloadSchema,
  renderFullPrompt,
} from "@rpi/shared";
import type { ResolvedQueryRequest, RetrievedChunk, SearchOptions } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import { runInspection } from "../src";
import type { GenerateInput, GenerateResult, PipelineDeps, VectorStoreAdapter } from "../src";

const chunk = (id: string, score: number, rejected = false): RetrievedChunk => ({
  id,
  text: `Text of ${id}.`,
  score,
  rawScore: score,
  rawMetric: "cosine_similarity",
  rank: 1,
  source: `${id}.md`,
  metadata: {},
  rejected,
});

const request: ResolvedQueryRequest = {
  adapterId: "mem",
  topK: 5,
  threshold: 0.7,
  systemPromptTemplate: "Use the context.\n{{chunks}}",
  model: "claude-sonnet-5-5",
  maxTokens: 256,
  chunkOrdering: "score",
  attribution: { enabled: true, llmPass: "auto" },
};

function setup(
  overrides: {
    search?: VectorStoreAdapter["search"];
    generate?: (i: GenerateInput) => Promise<GenerateResult>;
  } = {},
) {
  const calls: string[] = [];
  let now = 0;
  const results = [chunk("a", 0.9), chunk("b", 0.8), chunk("c", 0.4, true)];
  const adapter: VectorStoreAdapter = {
    name: "Fake store",
    kind: "in-memory",
    connect: async () => {},
    capabilities: () => ({
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
    }),
    search:
      overrides.search ??
      (async (_q: string, _o: SearchOptions) => {
        calls.push("search");
        now += 10;
        return results;
      }),
  };
  const generate = vi.fn(
    overrides.generate ??
      (async (_input: GenerateInput): Promise<GenerateResult> => {
        calls.push("generate");
        now += 200;
        return {
          text: "Answer.",
          model: "claude-sonnet-5-5",
          inputTokens: 50,
          outputTokens: 5,
          stopReason: "end_turn",
          warnings: [],
        };
      }),
  );
  const callTool = vi.fn(async () => {
    calls.push("attribute");
    now += 30;
    return {
      toolInput: { attributions: [{ sentence: 1, chunk: 1, confidence: "high" }] },
      stopReason: "tool_use",
    };
  });
  const deps: PipelineDeps = {
    getAdapter: async () => adapter,
    claude: { generate, callTool },
    attribution: { model: "claude-haiku-5-5" },
    clock: () => now,
    newId: () => "id-1",
    now: () => new Date("2026-10-31T12:00:00Z"),
  };
  return { deps, calls, generate, results };
}

describe("TC-API-007 pipeline executes stages in order and records timings", () => {
  it("runs search → generate → attribute and assembles a schema-valid payload", async () => {
    const { deps, calls } = setup();
    const payload = await runInspection(deps, { query: "What?", ...request });
    expect(calls).toEqual(["search", "generate", "attribute"]);
    expect(InspectionPayloadSchema.parse(payload)).toEqual(payload);
    expect(payload).toMatchObject({
      id: "id-1",
      createdAt: "2026-10-31T12:00:00.000Z",
      query: "What?",
      request,
    });
    expect(payload.metadata).toMatchObject({
      adapterName: "Fake store",
      adapterKind: "in-memory",
      nativeMetric: "cosine_similarity",
      searchDurationMs: 10,
      generationDurationMs: 200,
      attributionDurationMs: 30,
    });
    expect(payload.metadata.scoreHistogram.reduce((a, b) => a + b, 0)).toBe(
      payload.retrievedChunks.length,
    );
    expect(payload.prompt.includedChunkIds).toEqual(["a", "b"]);
    expect(payload.response.attributionStatus).toBe("complete");
    expect(payload.response.attribution).toEqual([
      expect.objectContaining({
        sentence: "Answer.",
        chunkId: "a",
        method: "llm",
        confidence: 0.9,
      }),
    ]);
  });

  it("asks the adapter for rejected candidates too", async () => {
    const search = vi.fn(async () => [chunk("a", 0.9)]);
    const { deps } = setup({ search });
    await runInspection(deps, { query: "q", ...request, topK: 3, threshold: 0.5 });
    expect(search).toHaveBeenCalledWith(
      "q",
      { topK: 3, threshold: 0.5, includeRejected: true },
      expect.objectContaining({ warn: expect.any(Function) }),
    );
  });

  it("injects chunks in the requested order", async () => {
    const { deps } = setup();
    const payload = await runInspection(deps, {
      query: "q",
      ...request,
      chunkOrdering: "reverse_score",
    });
    expect(payload.prompt.includedChunkIds).toEqual(["b", "a"]);
  });
});

describe("TC-RET-005 server histogram includes rejected candidates", () => {
  it("counts all 15 candidates when 5 are accepted and 10 rejected", async () => {
    const candidates = [
      ...[0.95, 0.9, 0.85, 0.8, 0.75].map((s, i) => chunk(`a${i}`, s)),
      ...[0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.35, 0.3, 0.2, 0.1].map((s, i) =>
        chunk(`r${i}`, s, true),
      ),
    ];
    const { deps } = setup({ search: async () => candidates });
    const payload = await runInspection(deps, { query: "q", ...request });
    expect(payload.metadata.scoreHistogram.reduce((a, b) => a + b, 0)).toBe(15);
    expect(payload.metadata.scoreHistogram).toEqual([0, 1, 1, 2, 2, 2, 2, 1, 2, 2]);
  });
});

describe("TC-RET-001 normalisation warnings from the adapter reach the payload", () => {
  it("collects adapter warnings once each", async () => {
    const { deps } = setup({
      search: async (_q, _o, context) => {
        context?.warn("Inner products outside [-1, 1]");
        context?.warn("Inner products outside [-1, 1]");
        return [chunk("a", 0.9)];
      },
    });
    const payload = await runInspection(deps, { query: "q", ...request });
    expect(payload.metadata.warnings).toEqual(["Inner products outside [-1, 1]"]);
  });
});

describe("TC-API-008 fullPrompt matches what is sent to Claude byte-for-byte", () => {
  it("sends exactly the payload's system prompt and user message", async () => {
    const { deps, generate } = setup();
    const payload = await runInspection(deps, { query: "What?", ...request });
    const sent = generate.mock.calls[0]![0];
    expect(sent.system).toBe(payload.prompt.systemPrompt);
    expect(sent.user).toBe(payload.prompt.userMessage);
    expect(renderFullPrompt(sent.system, sent.user)).toBe(payload.prompt.fullPrompt);
    expect(sent).toMatchObject({ model: "claude-sonnet-5-5", maxTokens: 256 });
  });
});

describe("TC-API-009 generation failure returns a partial payload", () => {
  it("keeps chunks and prompt and reports the error", async () => {
    const { deps } = setup({
      generate: async () => {
        throw new GenerationError("GENERATION_FAILED", "ANTHROPIC_API_KEY is not set", {
          hint: "Set it.",
        });
      },
    });
    const payload = await runInspection(deps, { query: "q", ...request });
    expect(payload.retrievedChunks).toHaveLength(3);
    expect(payload.prompt.fullPrompt).toContain("Text of a.");
    expect(payload.response).toMatchObject({
      text: "",
      inputTokens: 0,
      outputTokens: 0,
      stopReason: null,
      attributionStatus: "skipped",
      error: {
        code: "GENERATION_FAILED",
        message: "ANTHROPIC_API_KEY is not set",
        hint: "Set it.",
      },
    });
    expect(InspectionPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it("aggregates prompt and generation warnings without duplicates", async () => {
    const { deps } = setup({
      search: async () => [chunk("z", 0.1, true)],
      generate: async () => ({
        text: "I don't know",
        model: "m",
        inputTokens: 1,
        outputTokens: 1,
        stopReason: "max_tokens",
        warnings: [
          "Response truncated at maxTokens (256).",
          "Response truncated at maxTokens (256).",
        ],
      }),
    });
    const payload = await runInspection(deps, { query: "q", ...request });
    expect(payload.metadata.warnings).toEqual([
      "No chunks passed the threshold: the prompt contains no retrieved context.",
      "Response truncated at maxTokens (256).",
    ]);
  });
});

describe("TC-API-010 retrieval failures propagate with adapter context", () => {
  it("rethrows AdapterErrors unchanged", async () => {
    const error = new AdapterError("RETRIEVAL_FAILED", "store down", { adapterKind: "in-memory" });
    const { deps } = setup({ search: async () => Promise.reject(error) });
    await expect(runInspection(deps, { query: "q", ...request })).rejects.toBe(error);
  });

  it("wraps unexpected errors as RETRIEVAL_FAILED", async () => {
    const { deps } = setup({ search: async () => Promise.reject(new TypeError("boom")) });
    await expect(runInspection(deps, { query: "q", ...request })).rejects.toMatchObject({
      code: "RETRIEVAL_FAILED",
      adapterKind: "in-memory",
      message: expect.stringMatching(/Fake store.*boom/),
    });
  });
});
