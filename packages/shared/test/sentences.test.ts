import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { segmentSentences } from "../src/sentences";

const texts = (text: string) => segmentSentences(text).map((s) => s.text);

describe("TC-ATT-001 sentence segmentation offsets are exact", () => {
  const word = fc.constantFrom(
    "refunds",
    "take",
    "30",
    "days",
    "e.g.",
    "EU",
    "3.5",
    "Mr.",
    "ok",
    "£6.95",
  );
  const sentence = fc
    .tuple(fc.array(word, { minLength: 1, maxLength: 8 }), fc.constantFrom(".", "!", "?", ""))
    .map(([words, end]) => words.join(" ") + end);
  const text = fc
    .tuple(fc.array(sentence, { maxLength: 6 }), fc.constantFrom(" ", "  ", "\n", "\n\n", " \n"))
    .map(([sentences, sep]) => sentences.join(sep));

  it("text.slice(start, end) === sentence, in order and non-overlapping", () => {
    fc.assert(
      fc.property(text, (input) => {
        const segments = segmentSentences(input);
        let previousEnd = 0;
        for (const s of segments) {
          expect(input.slice(s.start, s.end)).toBe(s.text);
          expect(s.start).toBeGreaterThanOrEqual(previousEnd);
          expect(s.text).toBe(s.text.trim());
          expect(s.text.length).toBeGreaterThan(0);
          previousEnd = s.end;
        }
        // Every non-whitespace character belongs to exactly one segment.
        const covered = segments
          .map((s) => s.text)
          .join("")
          .replace(/\s+/g, "");
        expect(covered).toBe(input.replace(/\s+/g, ""));
      }),
    );
  });

  it("returns no segments for empty or whitespace-only text", () => {
    expect(segmentSentences("")).toEqual([]);
    expect(segmentSentences("  \n ")).toEqual([]);
  });
});

describe("TC-ATT-002 segmentation edge cases", () => {
  it("does not split at decimals, abbreviations or URLs", () => {
    expect(texts("Refunds take 3.5 days, e.g. for EU orders. See https://x.y/z.")).toEqual([
      "Refunds take 3.5 days, e.g. for EU orders.",
      "See https://x.y/z.",
    ]);
    expect(texts("Ask Mr. Smith. He knows, i.e. he wrote it.")).toEqual([
      "Ask Mr. Smith.",
      "He knows, i.e. he wrote it.",
    ]);
  });

  it("treats each Markdown list item as one unit", () => {
    const list =
      "You can:\n- Return it within 30 days. Keep the receipt.\n- Exchange it.\n1. Ask for store credit.";
    expect(texts(list)).toEqual([
      "You can:",
      "- Return it within 30 days. Keep the receipt.",
      "- Exchange it.",
      "1. Ask for store credit.",
    ]);
  });

  it("treats a fenced code block as one unit", () => {
    const text = "Run this. ```\nconst a = 1. b = 2;\nfoo.bar();\n``` Then restart.";
    expect(texts(text)).toEqual([
      "Run this.",
      "```\nconst a = 1. b = 2;\nfoo.bar();\n```",
      "Then restart.",
    ]);
  });

  it("keeps text without terminal punctuation as one sentence", () => {
    expect(texts("Standard shipping takes 3 to 5 working days")).toEqual([
      "Standard shipping takes 3 to 5 working days",
    ]);
  });

  it("falls back to a regex splitter without Intl.Segmenter", () => {
    const text = "Refunds take 3.5 days, e.g. for EU orders. See https://x.y/z. Done!";
    expect(segmentSentences(text, { segmenter: false }).map((s) => s.text)).toEqual([
      "Refunds take 3.5 days, e.g. for EU orders.",
      "See https://x.y/z.",
      "Done!",
    ]);
  });
});
