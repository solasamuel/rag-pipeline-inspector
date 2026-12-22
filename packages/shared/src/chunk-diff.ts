import type { RetrievedChunk } from "./types";

/**
 * Text identity for matching chunks across stores: case and whitespace are ignored, everything
 * else counts. The normalised text itself is the key, so there are no hash collisions.
 */
export const textFingerprint = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

export interface SharedChunk {
  left: RetrievedChunk;
  right: RetrievedChunk;
  /** "overlap": same source path, one text contains the other or they share ≥ 60 % (§18.9). */
  matchedBy: "id" | "text" | "overlap";
}

export interface ChunkSetDiff {
  /** In left order. */
  shared: SharedChunk[];
  leftOnly: RetrievedChunk[];
  rightOnly: RetrievedChunk[];
}

/** Share of the shorter text needed for an overlap pair. */
export const OVERLAP_MIN_SHARE = 0.6;

const wordsOf = (text: string) => textFingerprint(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Words of the shorter text also in the longer one (as a multiset), or the shorter text's whole
 * length when the longer contains it; undefined below the minimum share.
 */
function overlapOf(a: RetrievedChunk, b: RetrievedChunk): number | undefined {
  const [shorter, longer] = a.text.length <= b.text.length ? [a, b] : [b, a];
  const shortWords = wordsOf(shorter.text);
  if (shortWords.length === 0) return undefined;
  if (textFingerprint(longer.text).includes(textFingerprint(shorter.text)))
    return shortWords.length;
  const available = new Map<string, number>();
  for (const word of wordsOf(longer.text)) available.set(word, (available.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of shortWords) {
    const left = available.get(word) ?? 0;
    if (left > 0) {
      shared++;
      available.set(word, left - 1);
    }
  }
  return shared / shortWords.length >= OVERLAP_MIN_SHARE ? shared : undefined;
}

/**
 * Compares two chunk sets (FT-10.02). Chunks pair by id first; the rest pair by text, so the same
 * passage indexed in two stores under different ids still counts as shared; what is left pairs by
 * overlap, for two chunkers over the same notes (ARCHITECTURE §18.9). Each chunk pairs once.
 */
export function diffChunkSets(
  left: readonly RetrievedChunk[],
  right: readonly RetrievedChunk[],
): ChunkSetDiff {
  const pairs = new Map<RetrievedChunk, SharedChunk>();
  const unpairedRight = new Set(right);

  for (const l of left) {
    const r = right.find((c) => unpairedRight.has(c) && c.id === l.id);
    if (r) {
      pairs.set(l, { left: l, right: r, matchedBy: "id" });
      unpairedRight.delete(r);
    }
  }
  for (const l of left) {
    if (pairs.has(l)) continue;
    const key = textFingerprint(l.text);
    const r = right.find((c) => unpairedRight.has(c) && textFingerprint(c.text) === key);
    if (r) {
      pairs.set(l, { left: l, right: r, matchedBy: "text" });
      unpairedRight.delete(r);
    }
  }

  for (const l of left) {
    if (pairs.has(l)) continue;
    let best: { chunk: RetrievedChunk; shared: number } | undefined;
    for (const r of right) {
      if (!unpairedRight.has(r) || r.source !== l.source) continue;
      const shared = overlapOf(l, r);
      if (shared !== undefined && shared > (best?.shared ?? 0)) best = { chunk: r, shared };
    }
    if (best) {
      pairs.set(l, { left: l, right: best.chunk, matchedBy: "overlap" });
      unpairedRight.delete(best.chunk);
    }
  }

  return {
    shared: left.flatMap((l) => pairs.get(l) ?? []),
    leftOnly: left.filter((l) => !pairs.has(l)),
    rightOnly: right.filter((r) => unpairedRight.has(r)),
  };
}
