import { summariseAttribution } from "@rpi/shared";
import type { ResolvedQueryRequest, RetrievedChunk } from "@rpi/shared";
import { claudeFixtureFetch, claudeStreamResponse, claudeToolResponse } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { ClaudeClient, runInspection } from "../../src";
import type { VectorStoreAdapter } from "../../src";

const texts = [
  "Returns are accepted within 30 days of delivery for a full refund.",
  "Express shipping delivers the next working day if you order before 2pm.",
  "Standard shipping takes 3 to 5 working days within the UK.",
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
  capabilities: () => ({ nativeMetric: "cosine_similarity", supportsRejected: true, maxTopK: 50 }),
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

async function inspect(answer: string, toolAnswer: unknown) {
  const { fetch, requests } = claudeFixtureFetch(
    claudeStreamResponse({ deltas: [answer] }),
    claudeToolResponse("record_attributions", toolAnswer),
  );
  let now = 0;
  const payload = await runInspection(
    {
      getAdapter: async () => adapter,
      claude: new ClaudeClient({ apiKey: "sk-ant-test", fetch }),
      attribution: { model: "claude-haiku-5-5" },
      clock: () => (now += 5),
    },
    { query: "How do returns and shipping work?", ...request },
  );
  return { payload, requests };
}

describe("TC-ATT-013 grounded vs ungrounded fixture responses", () => {
  it("attributes most sentences of a grounded answer by direct quotes", async () => {
    const answer =
      "Returns are accepted within 30 days of delivery. You get a full refund within 30 days of delivery. " +
      "Express shipping delivers the next working day if you order before 2pm. " +
      "Standard shipping takes 3 to 5 working days within the UK. " +
      "Order before 2pm for next-day delivery with express shipping.";
    const { payload, requests } = await inspect(answer, { attributions: [] });
    const summary = summariseAttribution(payload.response.attribution);
    const total = payload.response.attribution.length;
    expect(total).toBe(5);
    expect(summary.attributed / total).toBeGreaterThanOrEqual(0.8);
    expect(requests).toHaveLength(1); // auto: ≥ 50% quoted, so no Claude pass
    expect(payload.response.attributionStatus).toBe("complete");
    expect(payload.metadata.attributionDurationMs).toBeGreaterThan(0);
  });

  it("flags an ungrounded answer as model knowledge", async () => {
    const answer =
      "Most retailers give you a couple of weeks to send things back. " +
      "Keep the receipt somewhere safe. Couriers are often faster in cities. " +
      "Some shops charge a restocking fee. Check the terms before you buy.";
    const { payload, requests } = await inspect(answer, {
      attributions: [1, 2, 3, 4, 5].map((s) => ({
        sentence: s,
        chunk: s === 5 ? 1 : 0,
        confidence: "low",
      })),
    });
    const summary = summariseAttribution(payload.response.attribution);
    const total = payload.response.attribution.length;
    expect(total).toBe(5);
    expect(summary.attributed / total).toBeLessThanOrEqual(0.2);
    expect(summary.modelKnowledge).toBe(4);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.body.model).toBe("claude-haiku-5-5");
    expect(payload.response.attributionStatus).toBe("complete");
    expect(payload.response.attribution[4]).toMatchObject({ chunkId: "doc0", method: "llm" });
  });

  it("skips attribution when generation fails", async () => {
    const { fetch } = claudeFixtureFetch(new Response("{}", { status: 500 }));
    const payload = await runInspection(
      {
        getAdapter: async () => adapter,
        claude: new ClaudeClient({ apiKey: "sk-ant-test", fetch, maxRetries: 0 }),
        attribution: { model: "claude-haiku-5-5" },
      },
      { query: "q", ...request },
    );
    expect(payload.response.error).toBeDefined();
    expect(payload.response).toMatchObject({ attributionStatus: "skipped", attribution: [] });
  });
});
