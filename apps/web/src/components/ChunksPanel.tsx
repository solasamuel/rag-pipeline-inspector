import { useState } from "react";
import type { InspectionPayload, RetrievedChunk } from "@rpi/shared";

const PREVIEW_CHARS = 100;

const formatValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

function ScoreBar({ score }: { score: number }) {
  return (
    <span className="score">
      <span
        className="score-bar"
        role="meter"
        aria-label="Score"
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={1}
      >
        <span className="score-fill" style={{ width: `${score * 100}%` }} />
      </span>
      <span className="score-value">{score.toFixed(2)}</span>
    </span>
  );
}

function ChunkCard({ chunk }: { chunk: RetrievedChunk }) {
  const [expanded, setExpanded] = useState(false);
  const preview =
    chunk.text.length > PREVIEW_CHARS ? `${chunk.text.slice(0, PREVIEW_CHARS)}…` : chunk.text;
  return (
    <article className="chunk-card">
      <header className="chunk-header">
        <span className="rank">#{chunk.rank}</span>
        <span className="source">{chunk.source}</span>
        <ScoreBar score={chunk.score} />
      </header>
      {expanded ? (
        <div className="chunk-details">
          <p className="chunk-text">{chunk.text}</p>
          <p className="raw-score">
            raw {chunk.rawScore.toFixed(3)} ({chunk.rawMetric})
          </p>
          {Object.keys(chunk.metadata).length > 0 && (
            <dl className="metadata">
              {Object.entries(chunk.metadata).map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{formatValue(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ) : (
        <p className="chunk-preview">{preview}</p>
      )}
      <button
        type="button"
        className="link-button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "Hide details" : "Show details"}
      </button>
    </article>
  );
}

export function ChunksPanel({ payload }: { payload?: InspectionPayload | undefined }) {
  const accepted = payload?.retrievedChunks.filter((c) => !c.rejected) ?? [];
  const rejected = payload?.retrievedChunks.filter((c) => c.rejected).length ?? 0;
  return (
    <section className="panel" aria-labelledby="chunks-title">
      <h2 id="chunks-title">
        Retrieved chunks {payload && <span className="count">{accepted.length}</span>}
      </h2>
      {!payload ? (
        <p className="empty">Run a query to see retrieved chunks.</p>
      ) : (
        <>
          {accepted.length === 0 && <p className="empty">No chunk scored above the threshold.</p>}
          {accepted.map((chunk) => (
            <ChunkCard key={chunk.id} chunk={chunk} />
          ))}
          {rejected > 0 && (
            <p className="rejected-note">
              {rejected} candidate{rejected === 1 ? "" : "s"} below the{" "}
              {payload.request.threshold.toFixed(2)} threshold
            </p>
          )}
        </>
      )}
    </section>
  );
}
