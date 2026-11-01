import type { DistanceMetric } from "./types";

export interface NormaliseOptions {
  /** The l2 value is a squared distance (Chroma's `l2` space). */
  squared?: boolean;
  onWarning?: (message: string) => void;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Maps a vector store's native score onto [0, 1], 1 = most similar (ARCHITECTURE §10.1).
 * Always finite; unknown metrics throw rather than leak un-normalised values.
 */
export function normaliseScore(
  raw: number,
  metric: DistanceMetric,
  { squared = false, onWarning }: NormaliseOptions = {},
): number {
  if (!Number.isFinite(raw)) {
    onWarning?.(`Vector store returned a non-finite score (${raw}); treated as 0`);
    return 0;
  }
  switch (metric) {
    case "cosine_similarity":
      return clamp01(raw);
    case "cosine_distance":
      return clamp01(1 - raw);
    case "l2":
      // Unit vectors are at most 2 apart (squared: 4).
      return clamp01(1 - raw / (squared ? 4 : 2));
    case "inner_product":
      if (Math.abs(raw) > 1) {
        onWarning?.(
          "Inner product scores outside [-1, 1]: vectors are not unit-normalised, so normalised scores are approximate",
        );
      }
      return clamp01((raw + 1) / 2);
    default:
      throw new Error(`Unknown distance metric "${String(metric)}"`);
  }
}

/** Collects warnings once each, in first-seen order. */
export function createWarningCollector() {
  const seen = new Set<string>();
  return {
    warn: (message: string) => void seen.add(message),
    get warnings() {
      return [...seen];
    },
  };
}
