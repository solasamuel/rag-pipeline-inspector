import type { Sentence } from "./sentences";
import type { Attribution, AttributionStatus, LlmPassMode } from "./types";

/** An injected chunk, in injection order (its index is Attribution.chunkIndex). */
export interface AttributionChunk {
  id: string;
  text: string;
  score: number;
}

export interface SubstringOptions {
  /** Minimum shared normalised substring that attributes a sentence. Default 20. */
  minMatch?: number;
}

export const DEFAULT_MIN_MATCH = 20;

const FOLD: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "″": '"',
  "–": "-",
  "—": "-",
  "−": "-",
};

/**
 * Lower-cases, folds curly quotes and dashes, and collapses whitespace. `map[k]` is the index in
 * the input of normalised character k, so matches can be reported in the original text.
 */
export function normaliseForMatch(input: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      if (pendingSpace === -1) pendingSpace = i;
      continue;
    }
    if (pendingSpace !== -1 && text.length > 0) {
      text += " ";
      map.push(pendingSpace);
    }
    pendingSpace = -1;
    for (const out of (FOLD[ch] ?? ch).toLowerCase()) {
      text += out;
      map.push(i);
    }
  }
  return { text, map };
}

const unattributed = (sentence: Sentence, sentenceIndex: number): Attribution => ({
  sentence: sentence.text,
  sentenceIndex,
  start: sentence.start,
  end: sentence.end,
  chunkIndex: null,
  chunkId: null,
  method: "none",
  confidence: 0,
});

/**
 * Pass 1 (ARCHITECTURE §11.2): attributes each sentence to the chunk sharing its longest
 * normalised substring of at least `minMatch` chars. Ties go to the higher-scoring chunk.
 * Returns one attribution per sentence, in order.
 */
export function substringPass(
  sentences: readonly Sentence[],
  chunks: readonly AttributionChunk[],
  { minMatch = DEFAULT_MIN_MATCH }: SubstringOptions = {},
): Attribution[] {
  const normalised = chunks.map((c) => normaliseForMatch(c.text).text);
  // Every minMatch-char window of every chunk, so a sentence window finds its candidates directly.
  const windows = new Map<string, [chunk: number, pos: number][]>();
  normalised.forEach((text, c) => {
    for (let pos = 0; pos + minMatch <= text.length; pos++) {
      const key = text.slice(pos, pos + minMatch);
      const hits = windows.get(key);
      if (hits) hits.push([c, pos]);
      else windows.set(key, [[c, pos]]);
    }
  });

  return sentences.map((sentence, sentenceIndex) => {
    const { text, map } = normaliseForMatch(sentence.text);
    let best = { length: 0, chunk: -1, start: 0 };
    for (let i = 0; i + minMatch <= text.length; i++) {
      for (const [c, pos] of windows.get(text.slice(i, i + minMatch)) ?? []) {
        const chunkText = normalised[c]!;
        // Not left-maximal: the same match was already measured from an earlier window.
        if (i > 0 && pos > 0 && text[i - 1] === chunkText[pos - 1]) continue;
        let length = minMatch;
        while (i + length < text.length && text[i + length] === chunkText[pos + length]) length++;
        const better =
          length > best.length ||
          (length === best.length && chunks[c]!.score > chunks[best.chunk]!.score);
        if (better) best = { length, chunk: c, start: i };
      }
    }
    if (best.chunk === -1) return unattributed(sentence, sentenceIndex);

    const spanStart = map[best.start]!;
    const spanEnd = map[best.start + best.length - 1]! + 1;
    return {
      sentence: sentence.text,
      sentenceIndex,
      start: sentence.start,
      end: sentence.end,
      chunkIndex: best.chunk,
      chunkId: chunks[best.chunk]!.id,
      method: "substring",
      confidence: Math.min(1, 0.6 + (0.4 * best.length) / text.length),
      matchedSpan: sentence.text.slice(spanStart, spanEnd),
    };
  });
}

/** One sentence as attributed by the Claude pass, after validation. Indices are 0-based. */
export interface LlmAttribution {
  sentenceIndex: number;
  chunkIndex: number | null;
  confidence: number;
}

const attributedCount = (attributions: readonly Attribution[]) =>
  attributions.filter((a) => a.chunkId !== null).length;

/** always/never as named; auto when fewer than half the sentences have a direct quote. */
export function shouldRunLlmPass(mode: LlmPassMode, pass1: readonly Attribution[]): boolean {
  if (pass1.length === 0 || mode === "never") return false;
  return mode === "always" || attributedCount(pass1) / pass1.length < 0.5;
}

/** Pass-1 attributions are evidence-backed and win; the Claude pass fills the rest. */
export function mergeAttributions(
  pass1: readonly Attribution[],
  pass2: readonly LlmAttribution[],
  includedChunkIds: readonly string[],
): Attribution[] {
  const llm = new Map(pass2.map((a) => [a.sentenceIndex, a]));
  return pass1.map((attribution) => {
    const fill = llm.get(attribution.sentenceIndex);
    if (attribution.method === "substring" || !fill) return attribution;
    const chunkId = fill.chunkIndex === null ? null : (includedChunkIds[fill.chunkIndex] ?? null);
    return chunkId === null
      ? { ...attribution, chunkIndex: null, chunkId: null, method: "none", confidence: 0 }
      : {
          ...attribution,
          chunkIndex: fill.chunkIndex,
          chunkId,
          method: "llm",
          confidence: fill.confidence,
        };
  });
}

export interface AttributionStatusInput {
  enabled: boolean;
  /** False when generation failed. */
  generated: boolean;
  mode: LlmPassMode;
  sentences: number;
  pass1Attributed: number;
  llmPass: "not-run" | "succeeded" | "failed";
}

/** ARCHITECTURE §11.3. */
export function attributionStatus(input: AttributionStatusInput): AttributionStatus {
  if (!input.enabled || !input.generated || input.sentences === 0) return "skipped";
  switch (input.llmPass) {
    case "succeeded":
      return "complete";
    case "failed":
      return input.pass1Attributed > 0 ? "partial" : "failed";
    case "not-run":
      // auto judged pass 1 sufficient; never leaves gaps the user chose not to fill.
      return input.mode === "never" && input.pass1Attributed < input.sentences
        ? "partial"
        : "complete";
  }
}

export interface AttributionSummary {
  attributed: number;
  modelKnowledge: number;
  /** Sentences per chunk id. */
  perChunk: Record<string, number>;
}

export function summariseAttribution(attributions: readonly Attribution[]): AttributionSummary {
  const perChunk: Record<string, number> = {};
  for (const { chunkId } of attributions) {
    if (chunkId !== null) perChunk[chunkId] = (perChunk[chunkId] ?? 0) + 1;
  }
  const attributed = attributedCount(attributions);
  return { attributed, modelKnowledge: attributions.length - attributed, perChunk };
}
