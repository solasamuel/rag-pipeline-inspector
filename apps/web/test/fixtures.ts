import {
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  buildHistogram,
  buildPrompt,
  partitionCandidates,
} from "@rpi/shared";
import type {
  AdapterSummary,
  InspectionPayload,
  InspectionStreamEvent,
  RetrievedChunk,
} from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "../src/api/client";

export const longText = "Refunds are accepted for unused items within thirty days of delivery. "
  .repeat(5)
  .trim();

export function makeChunks(): RetrievedChunk[] {
  return partitionCandidates(
    [
      {
        id: "refunds#0",
        text: longText,
        source: "policies/refunds.md",
        metadata: { path: "policies/refunds.md", ordinal: 0, tags: ["policy", "refund"] },
        score: 0.834,
        rawScore: 0.166,
        rawMetric: "cosine_distance",
      },
      {
        id: "archive#0",
        text: "Items could be returned within 14 days (2023 policy).",
        source: "archive/refunds-2023.md",
        metadata: {},
        score: 0.78,
        rawScore: 0.22,
        rawMetric: "cosine_distance",
      },
      {
        id: "shipping#1",
        text: "Express shipping delivers next working day.",
        source: "policies/shipping.md",
        metadata: {},
        score: 0.52,
        rawScore: 0.48,
        rawMetric: "cosine_distance",
      },
    ],
    { topK: 5, threshold: 0.7, includeRejected: true },
  );
}

/** Candidates c0, c1, … with the given scores, partitioned at threshold 0.7, topK 5. */
export function chunksWithScores(scores: number[]): RetrievedChunk[] {
  return partitionCandidates(
    scores.map((score, i) => ({
      id: `c${i}`,
      text: `Chunk ${i} text scoring ${score}.`,
      source: `docs/c${i}.md`,
      metadata: {},
      score,
      rawScore: 1 - score,
      rawMetric: "cosine_distance" as const,
    })),
    { topK: 5, threshold: 0.7, includeRejected: true },
  );
}

export function makePayload(
  overrides: Partial<InspectionPayload> = {},
  retrievedChunks: RetrievedChunk[] = makeChunks(),
): InspectionPayload {
  const query = "How long do I have to return an item?";
  const { warnings, ...prompt } = buildPrompt({
    template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
    chunks: retrievedChunks.filter((c) => !c.rejected),
    query,
  });
  return {
    schemaVersion: "1",
    id: "payload-1",
    createdAt: "2026-10-31T12:00:00.000Z",
    query,
    request: {
      adapterId: "sample",
      topK: 5,
      threshold: 0.7,
      systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      model: "claude-sonnet-5-5",
      maxTokens: 1024,
      chunkOrdering: "score",
      attribution: { enabled: true, llmPass: "auto" },
    },
    retrievedChunks,
    prompt,
    response: {
      text: "You have 30 days to return an unused item.",
      model: "claude-sonnet-5-5",
      inputTokens: 1350,
      outputTokens: 12,
      stopReason: "end_turn",
      attribution: [],
      attributionStatus: "skipped",
    },
    metadata: {
      adapterName: "In-memory JSON",
      adapterKind: "in-memory",
      nativeMetric: "cosine_distance",
      searchDurationMs: 12,
      generationDurationMs: 840,
      attributionDurationMs: 0,
      scoreHistogram: buildHistogram(retrievedChunks.map((c) => c.score)),
      warnings,
    },
    ...overrides,
  };
}

export const adapters: AdapterSummary[] = [
  { id: "sample", kind: "in-memory", status: "connected" },
  {
    id: "acme-chroma",
    kind: "chroma",
    status: "error",
    error: "The chroma adapter is not available in this version",
  },
];

export const defaults: ServerDefaults = {
  topK: 5,
  threshold: 0.7,
  systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  chunkOrdering: "score",
  attribution: { enabled: true, llmPass: "auto" },
  model: "claude-sonnet-5-5",
  maxTokens: 1024,
  generationEnabled: true,
};

/** An ApiClient double whose query() is controlled per test; other methods can be overridden. */
export function fakeApi(
  query: ApiClient["query"] = async () => makePayload(),
  overrides: Partial<ApiClient> = {},
): ApiClient {
  return {
    getAdapters: async () => adapters,
    connectAdapter: async (id) => ({ ...adapters.find((a) => a.id === id)!, status: "connected" }),
    getDefaults: async () => defaults,
    query,
    countTokens: async () => ({ inputTokens: 1342, model: defaults.model }),
    ...overrides,
  };
}

/** The /query/stream events that build `payload`, with its response text split into `deltas`. */
export function streamEvents(
  payload: InspectionPayload,
  deltas: string[],
): InspectionStreamEvent[] {
  const { response, metadata } = payload;
  const { attribution, attributionStatus, ...generated } = response;
  return [
    {
      event: "retrieval",
      data: {
        id: payload.id,
        createdAt: payload.createdAt,
        query: payload.query,
        request: payload.request,
        retrievedChunks: payload.retrievedChunks,
        metadata: {
          adapterName: metadata.adapterName,
          adapterKind: metadata.adapterKind,
          nativeMetric: metadata.nativeMetric,
          searchDurationMs: metadata.searchDurationMs,
          scoreHistogram: metadata.scoreHistogram,
        },
        warnings: metadata.warnings,
      },
    },
    { event: "prompt", data: { prompt: payload.prompt, warnings: [] } },
    ...deltas.map((text): InspectionStreamEvent => ({ event: "delta", data: { text } })),
    {
      event: "generation_done",
      data: {
        response: generated,
        generationDurationMs: metadata.generationDurationMs,
        warnings: [],
      },
    },
    {
      event: "attribution",
      data: {
        attribution,
        attributionStatus,
        attributionDurationMs: metadata.attributionDurationMs,
        warnings: [],
      },
    },
    { event: "done", data: { payload } },
  ];
}

/** Server-Sent Events text for `events`, as /query/stream writes it. */
export const sseText = (events: InspectionStreamEvent[]) =>
  events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
