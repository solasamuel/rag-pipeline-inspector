import { describe, expect, it } from "vitest";
import { normaliseForMatch, substringPass } from "../src/attribution";
import type { AttributionChunk } from "../src/attribution";
import { segmentSentences } from "../src/sentences";

const chunk = (id: string, text: string, score = 0.8): AttributionChunk => ({ id, text, score });

describe("TC-ATT-003 substring pass attributes direct quotes at ≥ 20 chars", () => {
  const chunks = [
    chunk("c1", "Our stores open at nine every morning."),
    chunk("c2", "Refunds are issued within 30 days of purchase."),
  ];

  it("attributes a sentence sharing exactly 20 normalised chars, with the matched span", () => {
    // "within 30 days of pu" is 20 chars of chunk 2; nothing around it matches.
    const text = "Within 30 days of pu.";
    const [a] = substringPass(segmentSentences(text), chunks);
    expect(a).toMatchObject({
      sentenceIndex: 0,
      chunkIndex: 1,
      chunkId: "c2",
      method: "substring",
      matchedSpan: "Within 30 days of pu",
      start: 0,
      end: text.length,
    });
  });

  it("leaves a 19-char overlap unattributed", () => {
    const [a] = substringPass(segmentSentences("Within 30 days of p."), chunks);
    expect(a).toMatchObject({ chunkIndex: null, chunkId: null, method: "none", confidence: 0 });
    expect(a?.matchedSpan).toBeUndefined();
  });

  it("matches across case, curly quotes, dashes and whitespace", () => {
    const quoted = chunk("q", `The policy says "refunds aren't available" for sale items — sorry.`);
    const text = "It says “REFUNDS AREN’T   available” for sale items – sorry.";
    const [a] = substringPass(segmentSentences(text), [quoted]);
    expect(a).toMatchObject({ chunkId: "q", method: "substring" });
    // The span is reported in the response's own characters.
    expect(text).toContain(a!.matchedSpan!);
  });

  it("returns one attribution per sentence, in order", () => {
    const text = "Refunds are issued within 30 days of purchase. I also like cake.";
    const result = substringPass(segmentSentences(text), chunks);
    expect(result.map((a) => [a.sentenceIndex, a.chunkId])).toEqual([
      [0, "c2"],
      [1, null],
    ]);
  });

  it("honours a configurable minimum match length", () => {
    const text = "Within 30 days of p.";
    expect(substringPass(segmentSentences(text), chunks, { minMatch: 15 })[0]?.chunkId).toBe("c2");
  });

  it("normalises predictably", () => {
    expect(normaliseForMatch("  “Hi”\t—  ‘there’ ").text).toBe(`"hi" - 'there'`);
  });
});

describe("TC-ATT-004 substring tie-break and confidence formula", () => {
  const span = "free returns on every order over fifty"; // 38 chars

  it("breaks a tie towards the higher-scoring chunk", () => {
    const chunks = [
      chunk("low", `Enjoy ${span} pounds.`, 0.8),
      chunk("high", `We offer ${span} quid.`, 0.9),
    ];
    const [a] = substringPass(segmentSentences(`You get ${span} today.`), chunks);
    expect(a?.chunkId).toBe("high");
    expect(a?.chunkIndex).toBe(1);
  });

  it("prefers the longest match over the higher score", () => {
    const chunks = [
      chunk("long", `${span} pounds`, 0.7),
      chunk("short", "free returns on every order", 0.95),
    ];
    expect(substringPass(segmentSentences(`${span} pounds.`), chunks)[0]?.chunkId).toBe("long");
  });

  it("confidence = min(1, 0.6 + 0.4 × matchLen / sentenceLen)", () => {
    const match = "aa shipping is free on orders over fifty pounds ok"; // 50 chars
    expect(match).toHaveLength(50);
    const sentence = match + " " + "z".repeat(49); // 100 chars
    const [a] = substringPass([{ text: sentence, start: 0, end: 100 }], [chunk("c", `x${match}y`)]);
    expect(a?.confidence).toBeCloseTo(0.8, 10);

    const [full] = substringPass([{ text: match, start: 0, end: 50 }], [chunk("c", match)]);
    expect(full?.confidence).toBe(1);
  });
});

describe("TC-ATT-005 substring pass performance", () => {
  it("p95 < 20 ms for a 2,000-char response against 10 × 500-char chunks", () => {
    const words =
      "refund shipping order return policy days working express standard warranty".split(" ");
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const prose = (chars: number) => {
      let s = "";
      while (s.length < chars)
        s += words[Math.floor(rand() * words.length)] + (rand() < 0.1 ? ". " : " ");
      return s.slice(0, chars);
    };
    const chunks = Array.from({ length: 10 }, (_, i) => chunk(`c${i}`, prose(500), 0.5 + i / 100));
    const response = prose(1500) + chunks[3]!.text.slice(100, 400) + prose(200);
    const sentences = segmentSentences(response);

    // Warm up first so JIT compilation is not counted against the budget.
    for (let i = 0; i < 10; i++) substringPass(sentences, chunks);
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      substringPass(sentences, chunks);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(20);
  });
});
