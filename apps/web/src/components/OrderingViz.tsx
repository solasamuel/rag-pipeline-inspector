export interface OrderingVizChunk {
  id: string;
  source: string;
  /** 1-based rank by score among the injected chunks. */
  rank: number;
}

const ROW = 18;

/** Injected position (right) against score rank (left); crossing lines mean non-score order. */
export function OrderingViz({ chunks }: { chunks: readonly OrderingVizChunk[] }) {
  if (chunks.length < 2) return null;
  let crossings = 0;
  chunks.forEach((a, i) => {
    for (const b of chunks.slice(i + 1)) if (a.rank > b.rank) crossings++;
  });
  const height = chunks.length * ROW + 8;
  return (
    <figure className="ordering-viz">
      <svg
        role="img"
        aria-label={`Injection order against score rank: ${crossings === 0 ? "in score order" : `${crossings} crossing${crossings === 1 ? "" : "s"}`}`}
        data-crossings={crossings}
        viewBox={`0 0 160 ${height}`}
        width={160}
        height={height}
      >
        <text x="2" y="10" className="viz-label">
          rank
        </text>
        <text x="158" y="10" className="viz-label" textAnchor="end">
          position
        </text>
        {chunks.map((chunk, i) => {
          const y1 = 12 + chunk.rank * ROW - ROW / 2;
          const y2 = 12 + (i + 1) * ROW - ROW / 2;
          return (
            <g key={chunk.id}>
              <title>{`${chunk.source}: rank ${chunk.rank}, injected ${i + 1}`}</title>
              <text x="2" y={y1 + 4} className="viz-num">
                {chunk.rank}
              </text>
              <line
                x1={22}
                y1={y1}
                x2={128}
                y2={y2}
                data-rank={chunk.rank}
                data-position={i + 1}
                className={chunk.rank === i + 1 ? "viz-line" : "viz-line moved"}
              />
              <text x="140" y={y2 + 4} className="viz-num">
                {i + 1}
              </text>
            </g>
          );
        })}
      </svg>
      {crossings > 0 && <figcaption className="ordering-note">not in score order</figcaption>}
    </figure>
  );
}
