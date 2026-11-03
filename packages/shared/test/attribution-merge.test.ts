import { describe, expect, it } from "vitest";
import {
  attributionStatus,
  mergeAttributions,
  shouldRunLlmPass,
  summariseAttribution,
} from "../src/attribution";
import type { Attribution } from "../src/types";

const sentence = (i: number, chunkId: string | null, method: Attribution["method"] = "none") => ({
  sentence: `S${i + 1}.`,
  sentenceIndex: i,
  start: i * 4,
  end: i * 4 + 3,
  chunkIndex: chunkId === null ? null : Number(chunkId.slice(1)) - 1,
  chunkId,
  method,
  confidence: chunkId === null ? 0 : 1,
});

describe("TC-ATT-006 LLM pass trigger rules", () => {
  const pass1 = (attributed: number) =>
    Array.from({ length: 10 }, (_, i) =>
      sentence(i, i < attributed ? "c1" : null, i < attributed ? "substring" : "none"),
    );

  it("auto runs only when fewer than half the sentences have a direct quote", () => {
    expect(shouldRunLlmPass("auto", pass1(6))).toBe(false);
    expect(shouldRunLlmPass("auto", pass1(5))).toBe(false);
    expect(shouldRunLlmPass("auto", pass1(4))).toBe(true);
  });

  it("always and never ignore pass 1", () => {
    expect(shouldRunLlmPass("always", pass1(10))).toBe(true);
    expect(shouldRunLlmPass("never", pass1(0))).toBe(false);
  });

  it("never runs for an empty response", () => {
    expect(shouldRunLlmPass("always", [])).toBe(false);
  });
});

describe("TC-ATT-010 merge: pass 1 wins, every sentence exactly once", () => {
  it("fills unattributed sentences from pass 2 and keeps pass-1 evidence", () => {
    const pass1 = [
      { ...sentence(0, "c1", "substring"), confidence: 0.9, matchedSpan: "quoted text" },
      sentence(1, null),
      sentence(2, null),
    ];
    const merged = mergeAttributions(
      pass1,
      [
        { sentenceIndex: 0, chunkIndex: 1, confidence: 0.9 },
        { sentenceIndex: 2, chunkIndex: null, confidence: 0.9 },
        { sentenceIndex: 1, chunkIndex: 2, confidence: 0.6 },
      ],
      ["c1", "c2", "c3"],
    );
    expect(merged).toHaveLength(3);
    expect(merged.map((a) => a.sentenceIndex)).toEqual([0, 1, 2]);
    expect(merged[0]).toEqual(pass1[0]);
    expect(merged[1]).toMatchObject({
      chunkIndex: 2,
      chunkId: "c3",
      method: "llm",
      confidence: 0.6,
    });
    expect(merged[2]).toMatchObject({
      chunkIndex: null,
      chunkId: null,
      method: "none",
      confidence: 0,
    });
    expect(merged[1]?.matchedSpan).toBeUndefined();
  });

  it("leaves sentences pass 2 did not mention as they were", () => {
    const pass1 = [sentence(0, null), sentence(1, null)];
    expect(
      mergeAttributions(pass1, [{ sentenceIndex: 1, chunkIndex: 0, confidence: 0.3 }], ["c1"]),
    ).toEqual([
      pass1[0],
      { ...pass1[1], chunkIndex: 0, chunkId: "c1", method: "llm", confidence: 0.3 },
    ]);
  });
});

describe("TC-ATT-011 attribution status transitions", () => {
  const base = {
    enabled: true,
    generated: true,
    mode: "auto" as const,
    sentences: 4,
    pass1Attributed: 1,
  };

  it("follows ARCHITECTURE §11.3", () => {
    expect(attributionStatus({ ...base, enabled: false, llmPass: "not-run" })).toBe("skipped");
    expect(attributionStatus({ ...base, generated: false, llmPass: "not-run" })).toBe("skipped");
    expect(attributionStatus({ ...base, llmPass: "succeeded" })).toBe("complete");
    expect(attributionStatus({ ...base, llmPass: "failed" })).toBe("partial");
    expect(attributionStatus({ ...base, pass1Attributed: 0, llmPass: "failed" })).toBe("failed");
  });

  it("treats a pass-1-only result as complete unless the Claude pass was switched off", () => {
    expect(attributionStatus({ ...base, pass1Attributed: 3, llmPass: "not-run" })).toBe("complete");
    expect(
      attributionStatus({ ...base, mode: "never", pass1Attributed: 0, llmPass: "not-run" }),
    ).toBe("partial");
    expect(
      attributionStatus({ ...base, mode: "never", pass1Attributed: 4, llmPass: "not-run" }),
    ).toBe("complete");
  });

  it("skips an empty response", () => {
    expect(
      attributionStatus({ ...base, sentences: 0, pass1Attributed: 0, llmPass: "not-run" }),
    ).toBe("skipped");
  });
});

describe("TC-ATT-012 attribution summary counts", () => {
  it("counts attributed, model-knowledge and per-chunk sentences", () => {
    const ids = ["c1", "c1", "c1", "c1", "c2", "c2", "c2", null, null, null];
    const attributions = ids.map((id, i) => sentence(i, id, id ? "substring" : "none"));
    expect(summariseAttribution(attributions)).toEqual({
      attributed: 7,
      modelKnowledge: 3,
      perChunk: { c1: 4, c2: 3 },
    });
  });
});
