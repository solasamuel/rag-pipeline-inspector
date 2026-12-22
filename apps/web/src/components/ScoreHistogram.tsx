const HEIGHT = 40;
const EPSILON = 1e-9;

type BucketState = "accepted" | "partial" | "rejected";

function bucketState(lower: number, upper: number, threshold: number): BucketState {
  if (lower >= threshold - EPSILON) return "accepted";
  if (upper > threshold + EPSILON) return "partial";
  return "rejected";
}

type DecisionState = "packed" | "mixed" | "dropped" | "empty";

/** One bucket per tenth of [0, 1]: how many candidates, and how many of them were packed. */
function decisionBuckets(decisions: readonly { score: number; packed: boolean }[], buckets = 10) {
  const out = Array.from({ length: buckets }, () => ({ count: 0, packed: 0 }));
  for (const { score, packed } of decisions) {
    const clamped = Math.min(1, Math.max(0, score));
    // Same bucketing as shared buildHistogram.
    const bucket = out[Math.min(buckets - 1, Math.floor(clamped * buckets + 1e-9))]!;
    bucket.count++;
    if (packed) bucket.packed++;
  }
  return out;
}

function decisionState({ count, packed }: { count: number; packed: number }): DecisionState {
  if (count === 0) return "empty";
  if (packed === count) return "packed";
  return packed === 0 ? "dropped" : "mixed";
}

/**
 * Relative fused scores of a budget run, bars marked by what the packer did. There is no marker:
 * a budget decides, not a score (ARCHITECTURE §18.9). States are told by pattern as well as colour.
 */
export function DecisionHistogram({
  decisions,
}: {
  decisions: readonly { score: number; packed: boolean }[];
}) {
  const buckets = decisionBuckets(decisions);
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const width = 100 / buckets.length;
  return (
    <figure className="histogram">
      <svg
        viewBox={`0 0 100 ${HEIGHT}`}
        preserveAspectRatio="none"
        role="list"
        aria-label="Relative fused score distribution"
      >
        <defs>
          <pattern id="bar-mixed-hatch" width="2" height="2" patternUnits="userSpaceOnUse">
            <rect width="2" height="2" className="bar-mixed-ground" />
            <path d="M0,2 L2,0" className="bar-mixed-line" />
          </pattern>
        </defs>
        {buckets.map((bucket, i) => {
          const lower = (i / buckets.length).toFixed(1);
          const upper = ((i + 1) / buckets.length).toFixed(1);
          const state = decisionState(bucket);
          const height = (bucket.count / max) * HEIGHT;
          const label =
            bucket.count === 0
              ? `${lower}–${upper}: 0 chunks`
              : `${lower}–${upper}: ${bucket.count} chunk${bucket.count === 1 ? "" : "s"}, ${bucket.packed} packed`;
          return (
            <rect
              key={i}
              role="listitem"
              aria-label={label}
              data-state={state}
              className={`bar bar-${state}`}
              x={i * width + 0.5}
              width={width - 1}
              y={HEIGHT - height}
              height={height}
            >
              <title>{label}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption>
        <span>0</span>
        <span>Relative fused score · rank fusion, not similarity</span>
        <span>1</span>
      </figcaption>
    </figure>
  );
}

/** Score distribution of every candidate (accepted and rejected) with the threshold overlaid. */
export function ScoreHistogram({
  histogram,
  threshold,
}: {
  histogram: readonly number[];
  threshold: number;
}) {
  const max = Math.max(1, ...histogram);
  const width = 100 / histogram.length;
  // Rounded so 0.7 renders at x=70, not 70.00000000000001.
  const markerX = Math.round(threshold * 1000) / 10;
  return (
    <figure className="histogram">
      <svg
        viewBox={`0 0 100 ${HEIGHT}`}
        preserveAspectRatio="none"
        role="list"
        aria-label="Score distribution"
      >
        {histogram.map((count, i) => {
          const lower = i / histogram.length;
          const upper = (i + 1) / histogram.length;
          const state = bucketState(lower, upper, threshold);
          const height = (count / max) * HEIGHT;
          return (
            <rect
              key={i}
              role="listitem"
              aria-label={`${lower.toFixed(1)}–${upper.toFixed(1)}: ${count} chunk${count === 1 ? "" : "s"}`}
              data-state={state}
              className={`bar bar-${state}`}
              x={i * width + 0.5}
              width={width - 1}
              y={HEIGHT - height}
              height={height}
            >
              <title>{`${lower.toFixed(1)}–${upper.toFixed(1)}: ${count}`}</title>
            </rect>
          );
        })}
        <line
          data-testid="threshold-marker"
          className="threshold-marker"
          x1={markerX}
          x2={markerX}
          y1={0}
          y2={HEIGHT}
        />
      </svg>
      <figcaption>
        <span>0</span>
        <span>Score distribution · threshold {threshold.toFixed(2)}</span>
        <span>1</span>
      </figcaption>
    </figure>
  );
}
