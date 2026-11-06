import { describe, expect, it } from "vitest";
import { diffChunkSets, textFingerprint } from "../src";
import type { RetrievedChunk } from "../src";

const chunk = (id: string, text: string, score = 0.8): RetrievedChunk => ({
  id,
  text,
  source: `${id.split("#")[0]}`,
  metadata: {},
  score,
  rawScore: score,
  rawMetric: "cosine_similarity",
  rank: 1,
  rejected: false,
});

const ids = (chunks: RetrievedChunk[]) => chunks.map((c) => c.id);

describe("TC-HIS-004 chunk set diff by id and text hash", () => {
  it("treats identical sets as all shared", () => {
    const set = [chunk("a#0", "Alpha."), chunk("b#0", "Beta.")];
    const diff = diffChunkSets(set, set);
    expect(diff.shared.map((s) => [s.left.id, s.right.id])).toEqual([
      ["a#0", "a#0"],
      ["b#0", "b#0"],
    ]);
    expect(diff.leftOnly).toEqual([]);
    expect(diff.rightOnly).toEqual([]);
  });

  it("treats disjoint sets as all unique", () => {
    const diff = diffChunkSets([chunk("a#0", "Alpha.")], [chunk("b#0", "Beta.")]);
    expect(diff.shared).toEqual([]);
    expect(ids(diff.leftOnly)).toEqual(["a#0"]);
    expect(ids(diff.rightOnly)).toEqual(["b#0"]);
  });

  it("matches same-text chunks from different stores as shared", () => {
    const left = [
      chunk("refunds.md#0", "You can return any unused item within 30 days."),
      chunk("shipping.md#1", "Express shipping takes one day."),
    ];
    const right = [
      chunk("4f1c-uuid", "You can  return any unused item\nwithin 30 days."),
      chunk("9a2b-uuid", "Warranty claims need a receipt."),
    ];
    const diff = diffChunkSets(left, right);
    expect(diff.shared.map((s) => [s.left.id, s.right.id, s.matchedBy])).toEqual([
      ["refunds.md#0", "4f1c-uuid", "text"],
    ]);
    expect(ids(diff.leftOnly)).toEqual(["shipping.md#1"]);
    expect(ids(diff.rightOnly)).toEqual(["9a2b-uuid"]);
  });

  it("prefers an id match and pairs each chunk at most once", () => {
    const left = [chunk("a#0", "Same text."), chunk("b#0", "Same text.")];
    const right = [chunk("b#0", "Same text.")];
    const diff = diffChunkSets(left, right);
    expect(diff.shared.map((s) => [s.left.id, s.right.id, s.matchedBy])).toEqual([
      ["b#0", "b#0", "id"],
    ]);
    expect(ids(diff.leftOnly)).toEqual(["a#0"]);
  });

  it("fingerprints ignore case and whitespace only", () => {
    expect(textFingerprint("Hello   World\n")).toBe(textFingerprint("hello world"));
    expect(textFingerprint("Hello world.")).not.toBe(textFingerprint("Hello world"));
  });
});
