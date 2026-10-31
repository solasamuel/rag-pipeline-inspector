/**
 * TD-METRIC-SET: unit vectors with known cosine similarity to the reference query vector [1, 0, 0].
 * Seeded identically into every store so normalised rankings can be compared across adapters.
 */
export const METRIC_SET_QUERY_VECTOR = [1, 0, 0];

const unit = (cos: number) => [cos, Math.sqrt(1 - cos * cos), 0];

export const METRIC_SET = [
  { id: "m-1.0", cosine: 1.0, text: "identical", source: "m1.md" },
  { id: "m-0.8", cosine: 0.8, text: "close", source: "m2.md" },
  { id: "m-0.5", cosine: 0.5, text: "related", source: "m3.md" },
  { id: "m-0.0", cosine: 0.0, text: "orthogonal", source: "m4.md" },
  { id: "m--0.6", cosine: -0.6, text: "opposite", source: "m5.md" },
].map((m) => ({ ...m, embedding: unit(m.cosine), metadata: { expectedCosine: m.cosine } }));
