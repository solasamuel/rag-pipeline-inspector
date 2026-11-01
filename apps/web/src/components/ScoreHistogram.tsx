const HEIGHT = 40;
const EPSILON = 1e-9;

type BucketState = "accepted" | "partial" | "rejected";

function bucketState(lower: number, upper: number, threshold: number): BucketState {
  if (lower >= threshold - EPSILON) return "accepted";
  if (upper > threshold + EPSILON) return "partial";
  return "rejected";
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
