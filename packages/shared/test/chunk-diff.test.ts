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

describe("TC-HYB-018 diffChunkSets pairs overlapping chunks from different chunkers", () => {
  const at = (id: string, source: string, text: string): RetrievedChunk => ({
    ...chunk(id, text),
    source,
  });
  const paragraphs = [
    "Take flat fields at dusk while the sky is still bright and even.",
    "Point the telescope a little east of the zenith, away from the setting sun, and track the sky during the series so that any stars land in different pixels on every frame.",
    "Aim for half the full well in each frame.",
  ];

  it("pairs a heading chunk with its best-overlapping paragraph chunk, once", () => {
    const heading = at("c-flats", "instruments/flats.md", `## Flats\n\n${paragraphs.join("\n\n")}`);
    const right = paragraphs.map((text, i) =>
      at(`instruments/flats.md#${i}`, "instruments/flats.md", text),
    );
    const diff = diffChunkSets([heading], right);
    expect(diff.shared.map((s) => [s.left.id, s.right.id, s.matchedBy])).toEqual([
      ["c-flats", "instruments/flats.md#1", "overlap"],
    ]);
    expect(ids(diff.rightOnly)).toEqual(["instruments/flats.md#0", "instruments/flats.md#2"]);
    expect(diff.leftOnly).toEqual([]);
  });

  it("pairs at 60 % or more shared text of the shorter chunk, on the same path only", () => {
    // Ten words, seven shared: 70 %.
    const left = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
    const seventy = "alpha beta gamma delta epsilon zeta eta lambda mu nu";
    const sameAt = diffChunkSets([at("l", "a.md", left)], [at("r", "a.md", seventy)]);
    expect(sameAt.shared.map((s) => s.matchedBy)).toEqual(["overlap"]);

    const otherPath = diffChunkSets([at("l", "a.md", left)], [at("r", "b.md", seventy)]);
    expect(otherPath.shared).toEqual([]);

    // Four of ten: 40 %.
    const forty = "alpha beta gamma delta xi omicron pi rho sigma tau";
    const below = diffChunkSets([at("l", "a.md", left)], [at("r", "a.md", forty)]);
    expect(below.shared).toEqual([]);
    expect(ids(below.leftOnly)).toEqual(["l"]);
    expect(ids(below.rightOnly)).toEqual(["r"]);
  });

  it("keeps id and text pairing as before, ahead of overlap", () => {
    const left = [
      at("same-id", "a.md", "First chunk text here."),
      at("x", "a.md", "Identical words in both stores."),
      at("y", "a.md", "alpha beta gamma delta epsilon zeta eta theta iota kappa"),
    ];
    const right = [
      at("other", "a.md", "alpha beta gamma delta epsilon zeta eta theta iota kappa"),
      at("z", "a.md", "identical   words in both stores."),
      at("same-id", "a.md", "First chunk text here, and more besides."),
    ];
    const diff = diffChunkSets(left, right);
    expect(diff.shared.map((s) => [s.left.id, s.right.id, s.matchedBy])).toEqual([
      ["same-id", "same-id", "id"],
      ["x", "z", "text"],
      ["y", "other", "text"],
    ]);
  });
});
