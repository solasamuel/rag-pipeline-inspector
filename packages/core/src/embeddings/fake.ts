import type { EmbeddingKind, EmbeddingProvider } from "./provider";

const TOKEN = /[\p{L}\p{N}]+/gu;

const STOPWORDS = new Set(
  (
    "a an and any are as at be by can could do does for from had has have how i if in is it its many me my " +
    "of on or our should so than that the their them there these they this to us was we were what when where " +
    "which who why will with would you your"
  ).split(" "),
);

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const ch of text) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function terms(text: string): string[] {
  return (text.toLowerCase().match(TOKEN) ?? [])
    .filter((t) => !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

/**
 * Deterministic, offline embeddings for tests and demos.
 *
 * Dimension 0 is a constant bias; the rest is a hashed bag of words. Both halves are unit length
 * and weighted equally, so cosine = (1 + bagOfWordsCosine) / 2: unrelated text scores ≈0.5 and
 * relevant text ≥0.7, which makes the default threshold meaningful on the bundled sample.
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
    const buckets = this.dimensions - 1;
    const v = new Array<number>(this.dimensions).fill(0);
    for (const term of terms(text)) {
      const hash = fnv1a(term);
      v[1 + (hash % buckets)]! += hash & 0x80000000 ? -1 : 1;
    }
    const bagNorm = Math.hypot(...v);
    if (bagNorm === 0) {
      v[0] = 1;
      return v;
    }
    return v.map((x, i) => (i === 0 ? Math.SQRT1_2 : (x / bagNorm) * Math.SQRT1_2));
  }
}
