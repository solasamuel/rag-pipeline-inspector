/**
 * Okabe–Ito colours, chosen to stay distinguishable with protan, deutan and tritan colour vision
 * (checked in TC-UI-017). Chunk numbers are shown too, so colour is never the only signal.
 */
export const ATTRIBUTION_PALETTE = [
  "#E69F00",
  "#56B4E9",
  "#009E73",
  "#F0E442",
  "#0072B2",
  "#D55E00",
  "#CC79A7",
] as const;

/**
 * Strongest tint of a palette colour behind response text. At full strength the darker colours
 * (blue, vermillion) fall below 7:1 against body text; at 50% every colour stays above 7:1 (WCAG AAA).
 */
export const MAX_TINT = 0.5;

/** Colour for the chunk at this injection index; repeats beyond the palette. */
export const colourFor = (chunkIndex: number): string =>
  ATTRIBUTION_PALETTE[chunkIndex % ATTRIBUTION_PALETTE.length]!;

/** Background strength for an attribution: 0.35 + 0.65 × confidence (ARCHITECTURE §11.4). */
export const opacityFor = (confidence: number) =>
  Math.round((0.35 + 0.65 * confidence) * 1000) / 1000;

/** CSS percentage of the chunk colour mixed into the panel background for this confidence. */
export const tintFor = (confidence: number) =>
  `${Math.round(opacityFor(confidence) * MAX_TINT * 100)}%`;

export const confidenceLabel = (confidence: number) =>
  confidence >= 0.8 ? "high" : confidence >= 0.5 ? "medium" : "low";
