import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { partitionCandidates } from "../src/partition";
import type { ScoredCandidate } from "../src/partition";
import { buildPreview, selectChunks } from "../src/preview";
import { buildPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "../src/prompt-builder";
import { buildHistogram } from "../src/histogram";
import type { InspectionPayload } from "../src/types";

const candidate = (id: string, score: number): ScoredCandidate => ({
  id,
  text: `Text of ${id}.`,
  source: `${id}.md`,
  metadata: {},
  score,
  rawScore: score,
  rawMetric: "cosine_similarity",
});

const ids = (chunks: { id: string }[]) => chunks.map((c) => c.id);

describe("TC-RET-007 selectAcceptedChunks matches server partitioner", () => {
  it("accepts exactly what the server would accept at the new threshold", () => {
    // Scores on a 0.05 grid force ties and exact-threshold hits.
    const score = fc.integer({ min: 0, max: 20 }).map((n) => n / 20);
    fc.assert(
      fc.property(
        fc.array(score, { maxLength: 40 }),
        score,
        score,
        fc.integer({ min: 1, max: 10 }),
        (scores, executedThreshold, newThreshold, topK) => {
          const candidates = scores.map((s, i) => candidate(`c${i}`, s));
          // What the server returned for the executed run…
          const payloadChunks = partitionCandidates(candidates, {
            topK,
            threshold: executedThreshold,
            includeRejected: true,
          });
          // …re-partitioned client-side must equal a server run at the new threshold.
          const client = selectChunks(payloadChunks, { topK, threshold: newThreshold });
          const server = partitionCandidates(candidates, {
            topK,
            threshold: newThreshold,
            includeRejected: true,
          });
          expect(ids(client.accepted)).toEqual(ids(server.filter((c) => !c.rejected)));
          expect(client.accepted.every((c) => !c.rejected && c.score >= newThreshold)).toBe(true);
          expect(client.rejected.every((c) => c.rejected && c.score < newThreshold)).toBe(true);
        },
      ),
    );
  });

  it("counts candidates above the threshold that Top K cut", () => {
    const chunks = partitionCandidates(
      [0.9, 0.8, 0.6, 0.5].map((s, i) => candidate(`c${i}`, s)),
      { topK: 2, threshold: 0.7, includeRejected: true },
    );
    const lowered = selectChunks(chunks, { topK: 2, threshold: 0.4 });
    expect(ids(lowered.accepted)).toEqual(["c0", "c1"]);
    expect(lowered.rejected).toEqual([]);
    expect(lowered.cappedByTopK).toBe(2);
    expect(selectChunks(chunks, { topK: 2, threshold: 0.7 }).cappedByTopK).toBe(0);
  });
});

function payloadFor(scores: number[]): InspectionPayload {
  const retrievedChunks = partitionCandidates(
    scores.map((s, i) => candidate(`c${i}`, s)),
    { topK: 5, threshold: 0.7, includeRejected: true },
  );
  const { warnings: _w, ...prompt } = buildPrompt({
    template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
    chunks: retrievedChunks.filter((c) => !c.rejected),
    query: "q?",
  });
  return {
    schemaVersion: "1",
    id: "p",
    createdAt: "2026-11-01T00:00:00.000Z",
    query: "q?",
    request: {
      adapterId: "sample",
      topK: 5,
      threshold: 0.7,
      systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      model: "m",
      maxTokens: 10,
      chunkOrdering: "score",
      attribution: { enabled: true, llmPass: "auto" },
    },
    retrievedChunks,
    prompt,
    response: {
      text: "",
      model: "m",
      inputTokens: 0,
      outputTokens: 0,
      stopReason: null,
      attribution: [],
      attributionStatus: "skipped",
    },
    metadata: {
      adapterName: "x",
      adapterKind: "in-memory",
      nativeMetric: "cosine_similarity",
      searchDurationMs: 0,
      generationDurationMs: 0,
      attributionDurationMs: 0,
      scoreHistogram: buildHistogram(retrievedChunks.map((c) => c.score)),
      warnings: [],
    },
  };
}

describe("TC-RET-009 preview rebuilds the prompt for the client threshold", () => {
  const payload = payloadFor([0.92, 0.81, 0.74, 0.66, 0.4]);
  const settings = {
    threshold: 0.7,
    systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
    chunkOrdering: "score" as const,
  };

  it("reproduces the executed prompt byte-for-byte at the executed settings", () => {
    expect(buildPreview(payload, settings).prompt).toEqual(payload.prompt);
  });

  it("returns the executed prompt itself, not a rebuild, when settings are unchanged", () => {
    const tampered = { ...payload, query: "a different query" };
    expect(buildPreview(tampered, settings).prompt).toBe(payload.prompt);
  });

  it("injects the newly accepted chunk when the threshold is lowered", () => {
    const preview = buildPreview(payload, { ...settings, threshold: 0.6 });
    expect(preview.prompt.includedChunkIds).toEqual(["c0", "c1", "c2", "c3"]);
    expect(ids(preview.rejected)).toEqual(["c4"]);
    expect(preview.prompt.tokenBreakdown.chunks).toBeGreaterThan(
      payload.prompt.tokenBreakdown.chunks,
    );
  });

  it("applies the chunk ordering", () => {
    const preview = buildPreview(payload, { ...settings, chunkOrdering: "reverse_score" });
    expect(preview.prompt.includedChunkIds).toEqual(["c2", "c1", "c0"]);
  });
});
