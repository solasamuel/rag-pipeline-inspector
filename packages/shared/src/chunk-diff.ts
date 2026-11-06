import type { RetrievedChunk } from "./types";

/**
 * Text identity for matching chunks across stores: case and whitespace are ignored, everything
 * else counts. The normalised text itself is the key, so there are no hash collisions.
 */
export const textFingerprint = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

export interface SharedChunk {
  left: RetrievedChunk;
  right: RetrievedChunk;
  matchedBy: "id" | "text";
}

export interface ChunkSetDiff {
  /** In left order. */
  shared: SharedChunk[];
  leftOnly: RetrievedChunk[];
  rightOnly: RetrievedChunk[];
}

/**
 * Compares two chunk sets (FT-10.02). Chunks pair by id first; the rest pair by text, so the same
 * passage indexed in two stores under different ids still counts as shared. Each chunk pairs once.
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

  return {
    shared: left.flatMap((l) => pairs.get(l) ?? []),
    leftOnly: left.filter((l) => !pairs.has(l)),
    rightOnly: right.filter((r) => unpairedRight.has(r)),
  };
}
