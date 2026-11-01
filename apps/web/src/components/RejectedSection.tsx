import type { RetrievedChunk } from "@rpi/shared";
import { ScoreBar } from "./ScoreBar";

/** Collapsed list of candidates below the threshold (they are not in the prompt). */
export function RejectedSection({ rejected }: { rejected: readonly RetrievedChunk[] }) {
  return (
    <details className="rejected-section">
      <summary>Below threshold ({rejected.length})</summary>
      {rejected.length === 0 ? (
        <p className="empty">No chunks below threshold</p>
      ) : (
        <ul className="rejected-list">
          {rejected.map((chunk) => (
            <li key={chunk.id} className="rejected-chunk" data-chunk-id={chunk.id}>
              <div className="chunk-header">
                <span className="rank">#{chunk.rank}</span>
                <span className="source">{chunk.source}</span>
                <ScoreBar score={chunk.score} />
              </div>
              <p className="raw-score">
                raw {chunk.rawScore.toFixed(3)} ({chunk.rawMetric})
              </p>
              <p className="chunk-text">{chunk.text}</p>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
