import { describe, expect, it } from "vitest";
import { orderChunks } from "../src/ordering";
import type { RetrievedChunk } from "../src/types";

const chunk = (id: string, score: number, source: string, ordinal?: number): RetrievedChunk => ({
  id,
  text: id,
  score,
  rawScore: score,
  rawMetric: "cosine_similarity",
  rank: 0,
  source,
  metadata: ordinal === undefined ? {} : { ordinal },
  rejected: false,
});

const chunks = [
  chunk("b#2", 0.9, "b.md", 2),
  chunk("a#1", 0.8, "a.md", 1),
  chunk("b#1", 0.7, "b.md", 1),
  chunk("c", 0.7, "c.md"),
];
const ids = (list: RetrievedChunk[]) => list.map((c) => c.id);

describe("TC-PRM-011 ordering strategies produce the correct injection order", () => {
  it("score keeps descending score order with stable ties", () => {
    expect(ids(orderChunks(chunks, "score"))).toEqual(["b#2", "a#1", "b#1", "c"]);
  });

  it("reverse_score puts the most relevant chunk last", () => {
    expect(ids(orderChunks(chunks, "reverse_score"))).toEqual(["c", "b#1", "a#1", "b#2"]);
  });

  it("document sorts by source then metadata.ordinal", () => {
    expect(ids(orderChunks(chunks, "document"))).toEqual(["a#1", "b#1", "b#2", "c"]);
  });

  it("does not mutate its input", () => {
    const copy = [...chunks];
    orderChunks(chunks, "document");
    expect(chunks).toEqual(copy);
  });
});
