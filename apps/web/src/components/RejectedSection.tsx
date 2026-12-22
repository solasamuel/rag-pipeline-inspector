import { useId } from "react";
import type { RetrievalPipelineInfo, RetrievedChunk } from "@rpi/shared";
import { DROP_REASONS, ProvenanceTable, StageBadges } from "./Provenance";
import { ScoreBar } from "./ScoreBar";

/** Budget runs: what the dropped section needs besides the chunks. */
export interface PackerDropContext {
  stages: RetrievalPipelineInfo["stages"];
  budgetTokens: number;
  nextInLine?: { chunk: RetrievedChunk; shortfall: number } | undefined;
}

/**
 * Collapsed list of candidates not in the prompt: below the threshold, or, for a budget run,
 * dropped by the packer and grouped by reason (ARCHITECTURE §18.9).
 */
export function RejectedSection({
  rejected,
  packer,
}: {
  rejected: readonly RetrievedChunk[];
  packer?: PackerDropContext | undefined;
}) {
  if (packer) return <PackerDrops dropped={rejected} packer={packer} />;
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

const REASON_ORDER = ["budget", "duplicate", "filtered", "other"] as const;

function PackerDrops({
  dropped,
  packer,
}: {
  dropped: readonly RetrievedChunk[];
  packer: PackerDropContext;
}) {
  const byFused = [...dropped].sort((a, b) => a.rank - b.rank);
  const groups = REASON_ORDER.map((reason) => ({
    reason,
    chunks: byFused.filter((chunk) => (chunk.provenance?.pack.reason ?? "other") === reason),
  })).filter((group) => group.chunks.length > 0);
  return (
    <details className="rejected-section">
      <summary>Dropped by the packer ({dropped.length})</summary>
      {groups.length === 0 ? (
        <p className="empty">The packer dropped no chunk.</p>
      ) : (
        groups.map((group) => (
          <DropGroup
            key={group.reason}
            title={DROP_REASONS[group.reason].group}
            chunks={group.chunks}
            packer={packer}
          />
        ))
      )}
    </details>
  );
}

function DropGroup({
  title,
  chunks,
  packer,
}: {
  title: string;
  chunks: readonly RetrievedChunk[];
  packer: PackerDropContext;
}) {
  const headingId = useId();
  return (
    <>
      <h3 id={headingId} className="drop-group">
        {title}
      </h3>
      <ul className="rejected-list" aria-labelledby={headingId}>
        {chunks.map((chunk) => {
          const next = packer.nextInLine?.chunk.id === chunk.id ? packer.nextInLine : undefined;
          return (
            <li
              key={chunk.id}
              className={next ? "rejected-chunk next-in-line" : "rejected-chunk"}
              data-chunk-id={chunk.id}
              data-next-in-line={next ? "true" : undefined}
            >
              <div className="chunk-header">
                <span className="rank">#{chunk.rank}</span>
                <span className="source">{chunk.source}</span>
                <span className="decision">Dropped — {title.toLowerCase()}</span>
                <StageBadges chunk={chunk} stages={packer.stages} />
                <span className="drop-tokens">{chunk.provenance?.pack.tokens} tokens</span>
              </div>
              {next && (
                <p className="next-in-line-note">
                  next in line — needs {next.shortfall} more tokens
                </p>
              )}
              <ProvenanceTable
                chunk={chunk}
                stages={packer.stages}
                budgetTokens={packer.budgetTokens}
              />
              <p className="chunk-text">{chunk.text}</p>
            </li>
          );
        })}
      </ul>
    </>
  );
}
