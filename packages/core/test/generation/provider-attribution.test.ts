import { resolveQueryRequest } from "@rpi/shared";
import type { ResolvedQueryRequest, RetrievedChunk } from "@rpi/shared";
import { createFakeOpenAiChat } from "@rpi/testing";
import type { ChatScript } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { OpenAiChatProvider, RECORD_ATTRIBUTIONS_TOOL, runInspection } from "../../src";
import type { VectorStoreAdapter } from "../../src";

const BASE = "http://127.0.0.1:7070/v1";
const SMALL_MODEL_WARNING =
  "Attribution pass 2 was produced by a local model and may be unreliable";

const chunks: RetrievedChunk[] = [
  "Dome flats are taken at dusk with the dome lamp on.",
  "Sky flats need a clear sky shortly after sunset.",
].map((text, i) => ({
  id: `c${i + 1}`,
  text,
  score: 0.9 - i * 0.05,
  rawScore: 0.9 - i * 0.05,
  rawMetric: "cosine_similarity",
  rank: i + 1,
  source: `flats/${i + 1}.md`,
  metadata: {},
  rejected: false,
}));
const adapter: VectorStoreAdapter = {
  name: "Fixture",
  kind: "in-memory",
  connect: async () => {},
  capabilities: () => ({ nativeMetric: "cosine_similarity", supportsRejected: true, maxTopK: 10 }),
  search: async () => chunks,
};
const ANSWER = ["Dome flats are taken at dusk with the dome lamp on. ", "Use them nightly."];
const VALID = {
  attributions: [
    { sentence: 1, chunk: 1, confidence: "high" },
    { sentence: 2, chunk: 0, confidence: "low" },
  ],
};

function request(llmPass?: "auto" | "always" | "never"): ResolvedQueryRequest & { query: string } {
  const resolved = resolveQueryRequest(
    {
      query: "When are dome flats taken?",
      adapterId: "fixture",
      threshold: 0.5,
      ...(llmPass ? { attribution: { enabled: true, llmPass } } : {}),
    },
    { model: "openai-chat:qwen3.5-4b", maxTokens: 128 },
  );
  return { query: "When are dome flats taken?", ...resolved };
}

async function run(llmPass?: "auto" | "always" | "never", script: ChatScript = {}) {
  const fake = createFakeOpenAiChat({ script: { deltas: ANSWER, structured: VALID, ...script } });
  const chat = new OpenAiChatProvider(
    { baseURL: BASE, fetch: fake.fetch, traceHeader: "x-trace" },
    "qwen3.5-4b",
  );
  const payload = await runInspection(
    { getAdapter: async () => adapter, generation: chat },
    request(llmPass),
  );
  const structuredCalls = fake.requests.filter(
    (r) => r.path === "/v1/chat/completions" && (r.body as { stream?: boolean }).stream !== true,
  );
  return { payload, fake, structuredCalls };
}

describe("TC-LGN-017 pass 2 via json_schema response_format parses", () => {
  it("asks with the record_attributions schema and parses the constrained JSON", async () => {
    const { payload, structuredCalls } = await run("always");
    expect(structuredCalls).toHaveLength(1);
    const body = structuredCalls[0]!.body as Record<string, unknown>;
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "record_attributions",
        schema: RECORD_ATTRIBUTIONS_TOOL.input_schema,
      },
    });
    expect(body).toMatchObject({ model: "qwen3.5-4b", stream: false });
    expect(payload.response.attributionStatus).toBe("complete");
    const second = payload.response.attribution.find((a) => a.sentence === "Use them nightly.");
    expect(second).toMatchObject({ chunkId: null });
  });

  it("retries once on malformed output", async () => {
    const fake = createFakeOpenAiChat({ script: { deltas: ANSWER, structuredText: "{not json" } });
    let calls = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await fake.fetch(input, init);
      if (String(input).endsWith("/chat/completions") && ++calls === 2) {
        fake.setScript({ deltas: ANSWER, structured: VALID });
      }
      return response;
    };
    const chat = new OpenAiChatProvider({ baseURL: BASE, fetch }, "qwen3.5-4b");
    const payload = await runInspection(
      { getAdapter: async () => adapter, generation: chat },
      request("always"),
    );
    expect(calls).toBe(3);
    expect(payload.response.attributionStatus).toBe("complete");
  });

  it("degrades to direct quotes after two malformed answers", async () => {
    const { payload, structuredCalls } = await run("always", { structuredText: "[]" });
    expect(structuredCalls).toHaveLength(2);
    expect(payload.response.attributionStatus).toBe("partial");
  });

  it("carries the run id on the attribution request", async () => {
    const { payload, structuredCalls } = await run("always");
    expect(structuredCalls[0]!.headers["x-trace"]).toBe(payload.id);
  });
});

describe("TC-LGN-018 small-model attribution carries a warning", () => {
  it("warns when pass 2 ran on a non-Claude provider", async () => {
    const { payload } = await run("always");
    expect(payload.metadata.warnings).toContain(SMALL_MODEL_WARNING);
  });

  it("does not warn when pass 2 did not run", async () => {
    const { payload } = await run();
    expect(payload.metadata.warnings).not.toContain(SMALL_MODEL_WARNING);
  });
});

describe("TC-LGN-019 pass 2 off by default for non-Claude; toggle works; pass 1 intact", () => {
  it("defaults llmPass to never for a non-Claude provider and keeps auto for Claude", () => {
    expect(request().attribution).toEqual({ enabled: true, llmPass: "never" });
    expect(
      resolveQueryRequest(
        { query: "q", adapterId: "a" },
        { model: "claude-sonnet-5-5", maxTokens: 1 },
      ).attribution,
    ).toEqual({ enabled: true, llmPass: "auto" });
  });

  it("runs pass 1 only by default, pass 2 with always, and the same pass 1 in both", async () => {
    const off = await run();
    const on = await run("always");
    expect(off.structuredCalls).toHaveLength(0);
    expect(on.structuredCalls).toHaveLength(1);
    const direct = (p: typeof off.payload) =>
      p.response.attribution.filter((a) => a.method === "substring");
    expect(direct(on.payload)).toEqual(direct(off.payload));
    expect(direct(off.payload)).toHaveLength(1);
  });
});
