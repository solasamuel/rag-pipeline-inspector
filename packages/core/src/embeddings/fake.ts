import type { EmbeddingKind, EmbeddingProvider } from "./provider";

const TOKEN = /[\p{L}\p{N}]+/gu;

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const ch of text) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Deterministic, offline embeddings for tests and demos: a hashed bag of words, L2-normalised.
 * Texts sharing words get higher cosine similarity, so retrieval behaves plausibly.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly id: string;

  constructor(readonly dimensions = 256) {
    this.id = `fake:${dimensions}`;
  }

  async embed(texts: string[], _kind?: EmbeddingKind): Promise<number[][]> {
    return texts.map((text) => this.vector(text));
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const token of text.toLowerCase().match(TOKEN) ?? []) {
      const hash = fnv1a(token);
      v[hash % this.dimensions]! += hash & 0x80000000 ? -1 : 1;
    }
    const norm = Math.hypot(...v);
    if (norm === 0) {
      v[0] = 1;
      return v;
    }
    return v.map((x) => x / norm);
  }
}
