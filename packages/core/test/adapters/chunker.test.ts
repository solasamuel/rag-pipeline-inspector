import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chunkText } from "../../src";

const SENTENCE = "The quick brown fox jumps over the lazy dog again.";

/** A paragraph of exactly `length` chars made of 50-char sentences, ending in a full stop. */
const para = (length: number) => {
  let text = "";
  while (text.length < length) text += (text ? " " : "") + SENTENCE;
  return (
    text
      .slice(0, length - 1)
      .trimEnd()
      .padEnd(length - 1, "x") + "."
  );
};

const squash = (s: string) => s.replace(/\s+/g, "");

describe("TC-ADP-021 paragraph chunker respects min/max bounds", () => {
  it("merges short paragraphs, splits a long one on sentences and keeps a mid-sized one whole", () => {
    const paragraphs = [para(30), para(40), para(50), para(1200), para(450)];
    const text = paragraphs.join("\n\n");
    const chunks = chunkText(text);

    expect(chunks[0]!.text).toBe(paragraphs.slice(0, 3).join("\n\n"));
    expect(chunks[0]!.text.length).toBeGreaterThanOrEqual(100);
    expect(chunks.at(-1)!.text).toBe(paragraphs[4]);

    const long = chunks.slice(1, -1);
    expect(long.length).toBeGreaterThanOrEqual(3);
    for (const piece of long) {
      expect(piece.text.length).toBeLessThanOrEqual(500);
      expect(piece.text.length).toBeGreaterThanOrEqual(100);
      expect(piece.text.endsWith(".")).toBe(true);
    }
    expect(long.map((c) => c.text).join(" ")).toBe(paragraphs[3]);
  });

  it("merges a short trailing fragment into the previous chunk when it fits", () => {
    const text = [para(300), para(40)].join("\n\n");
    expect(chunkText(text).map((c) => c.text)).toEqual([text]);
  });

  it("keeps a short trailing fragment alone when merging would exceed 1.2 × max", () => {
    // 500 + "\n\n" + 99 = 601 > 600
    const text = [para(500), para(99)].join("\n\n");
    expect(chunkText(text).map((c) => c.text.length)).toEqual([500, 99]);
  });

  it("honours custom bounds", () => {
    const chunks = chunkText(para(400), { minChars: 20, maxChars: 120 });
    expect(chunks.every((c) => c.text.length <= 120)).toBe(true);
  });

  it("never exceeds 1.2 × max and preserves all content in order (property)", () => {
    const paragraph = fc.integer({ min: 1, max: 1500 }).map(para);
    fc.assert(
      fc.property(fc.array(paragraph, { minLength: 1, maxLength: 8 }), (paragraphs) => {
        const text = paragraphs.join("\n\n");
        const chunks = chunkText(text);
        for (const chunk of chunks) {
          expect(chunk.text.length).toBeLessThanOrEqual(600);
          expect(text.slice(chunk.charStart, chunk.charEnd)).toBe(chunk.text);
        }
        expect(squash(chunks.map((c) => c.text).join(""))).toBe(squash(text));
      }),
    );
  });
});

describe("TC-ADP-022 chunker handles CRLF, empty and boundary-less input", () => {
  it("splits CRLF text identically to LF", () => {
    const lf = [para(120), `${para(200)}\n${para(150)}`, para(700)].join("\n\n");
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(chunkText(crlf).map((c) => c.text)).toEqual(chunkText(lf).map((c) => c.text));
  });

  it("yields no chunks for empty or blank text", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("\n\n  \r\n\t")).toEqual([]);
  });

  it("hard-splits boundary-less text on whitespace into chunks ≤ 500 chars", () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${i}`);
    const text = words
      .join(" ")
      .slice(0, 2000)
      .replace(/\s\S*$/, "");
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(500);
      expect(chunk.text).toBe(chunk.text.trim());
    }
    expect(chunks.map((c) => c.text).join(" ")).toBe(text);
  });

  it("cuts text with no whitespace at all at max chars", () => {
    const chunks = chunkText("a".repeat(1200));
    expect(chunks.map((c) => c.text.length)).toEqual([500, 500, 200]);
  });
});

describe("TC-ADP-023 chunk offsets are accurate", () => {
  it("file.slice(charStart, charEnd) is the chunk text, after CRLF normalisation", () => {
    const file = `\r\n# Title\r\n\r\n${para(90)}\r\n\r\n${para(800)}\r\n`;
    for (const chunk of chunkText(file)) {
      expect(file.slice(chunk.charStart, chunk.charEnd).replace(/\r\n/g, "\n")).toBe(chunk.text);
    }
  });
});
