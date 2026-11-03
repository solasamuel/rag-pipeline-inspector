import { useState } from "react";
import { selectChunks } from "@rpi/shared";
import type { ChunkSelection, InspectionPayload, RetrievedChunk } from "@rpi/shared";
import { colourFor } from "../attribution-palette";
import { RejectedSection } from "./RejectedSection";
import { ScoreBar } from "./ScoreBar";
import { ScoreHistogram } from "./ScoreHistogram";
import { ThresholdSlider } from "./ThresholdSlider";

const PREVIEW_CHARS = 100;

const formatValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

function ChunkCard({
  chunk,
  injectedIndex,
  highlighted,
}: {
  chunk: RetrievedChunk;
  /** Position in the executed prompt; matches the response's attribution badges. */
  injectedIndex: number;
  highlighted: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview =
    chunk.text.length > PREVIEW_CHARS ? `${chunk.text.slice(0, PREVIEW_CHARS)}…` : chunk.text;
  return (
    <article
      className={highlighted ? "chunk-card highlighted" : "chunk-card"}
      data-chunk-id={chunk.id}
      data-highlighted={highlighted ? "true" : undefined}
    >
      <header className="chunk-header">
        <span className="rank">#{chunk.rank}</span>
        {injectedIndex >= 0 && (
          <span
            className="chunk-badge"
            style={{ borderColor: colourFor(injectedIndex) }}
            title="Number used by the response's attribution"
          >
            [{injectedIndex + 1}]
          </span>
        )}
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

export interface ChunksPanelProps {
  payload?: InspectionPayload | undefined;
  /** Chunks re-partitioned at the client threshold; defaults to the executed partition. */
  selection?: ChunkSelection | undefined;
  /** Client threshold; defaults to the executed threshold. */
  threshold?: number | undefined;
  onThresholdChange?: ((threshold: number) => void) | undefined;
  /** Chunk behind the hovered or focused response sentence. */
  highlightedChunkId?: string | undefined;
}

export function ChunksPanel({
  payload,
  selection,
  threshold,
  onThresholdChange,
  highlightedChunkId,
}: ChunksPanelProps) {
  return (
    <section className="panel" aria-labelledby="chunks-title">
      <h2 id="chunks-title">
        Retrieved chunks{" "}
        {payload && (
          <span className="count">
            {(selection ?? selectChunks(payload.retrievedChunks, payload.request)).accepted.length}
          </span>
        )}
      </h2>
      {!payload ? (
        <p className="empty">Run a query to see retrieved chunks.</p>
      ) : (
        <PanelBody
          payload={payload}
          selection={selection ?? selectChunks(payload.retrievedChunks, payload.request)}
          threshold={threshold ?? payload.request.threshold}
          onThresholdChange={onThresholdChange}
          highlightedChunkId={highlightedChunkId}
        />
      )}
    </section>
  );
}

function PanelBody({
  payload,
  selection: { accepted, rejected, chunks, cappedByTopK },
  threshold,
  onThresholdChange,
  highlightedChunkId,
}: {
  payload: InspectionPayload;
  selection: ChunkSelection;
  threshold: number;
  onThresholdChange?: ((threshold: number) => void) | undefined;
  highlightedChunkId?: string | undefined;
}) {
  const { topK } = payload.request;
  const poolExhausted =
    chunks.length > 0 &&
    rejected.length === 0 &&
    cappedByTopK === 0 &&
    (threshold < payload.request.threshold || threshold === 0);
  return (
    <>
      <div className="retrieval-controls">
        <ScoreHistogram histogram={payload.metadata.scoreHistogram} threshold={threshold} />
        {onThresholdChange && (
          <ThresholdSlider
            value={threshold}
            includedCount={accepted.length}
            onChange={onThresholdChange}
          />
        )}
      </div>
      {cappedByTopK > 0 && (
        <p className="hint-note">
          {cappedByTopK} more above the threshold {cappedByTopK === 1 ? "was" : "were"} left out by
          Top K ({topK}); raise Top K and re-run to include them.
        </p>
      )}
      {poolExhausted && (
        <p className="hint-note">
          Every candidate the store returned is included. To see more chunks, re-run with a higher
          Top K (the adapter fetches Top K × 3 candidates).
        </p>
      )}
      {accepted.length === 0 && <p className="empty">No chunk scored above the threshold.</p>}
      {accepted.map((chunk: RetrievedChunk) => (
        <ChunkCard
          key={chunk.id}
          chunk={chunk}
          injectedIndex={payload.prompt.includedChunkIds.indexOf(chunk.id)}
          highlighted={chunk.id === highlightedChunkId}
        />
      ))}
      <RejectedSection rejected={rejected} />
    </>
  );
}
