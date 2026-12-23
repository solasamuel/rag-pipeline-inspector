import { useEffect, useRef, useState } from "react";
import { contextWindowFor, selectByBudget, selectChunks, stagesInUse } from "@rpi/shared";
import type { BudgetPreview, ChunkSelection, InspectionPayload, RetrievedChunk } from "@rpi/shared";
import { BUDGET_STEP, BudgetSlider } from "./BudgetSlider";
import { PackingMeter } from "./PackingMeter";
import { colourFor } from "../attribution-palette";
import {
  Abbr,
  fusedRawLine,
  kindName,
  MetricName,
  ProvenanceTable,
  StageBadges,
} from "./Provenance";
import { RejectedSection } from "./RejectedSection";
import type { PackerDropContext } from "./RejectedSection";
import { ScoreBar } from "./ScoreBar";
import { DecisionHistogram, ScoreHistogram } from "./ScoreHistogram";
import { StageTable } from "./StageTable";
import { ThresholdSlider } from "./ThresholdSlider";

const PREVIEW_CHARS = 100;

const formatValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * A pipeline's heading path and tags are lists of strings: shown as written, so that what the
 * remote side sent is what the user reads (JSON would escape quotes and backslashes).
 */
const formatPipelineValue = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value.join(" · ")
    : formatValue(value);

function ChunkCard({
  chunk,
  injectedIndex,
  highlighted,
  packer,
}: {
  chunk: RetrievedChunk;
  /** Position in the executed prompt; matches the response's attribution badges. */
  injectedIndex: number;
  highlighted: boolean;
  /** Budget runs: the stages and the budget the provenance is read against. */
  packer?: PackerDropContext | undefined;
}) {
  const provenance = packer ? chunk.provenance : undefined;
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
        {provenance && packer && (
          <>
            <span className="decision">Packed</span>
            <StageBadges chunk={chunk} stages={packer.stages} />
          </>
        )}
        <ScoreBar score={chunk.score} kind={chunk.rawMetric} />
      </header>
      {provenance && packer && (
        <>
          <p className="raw-score fused-note">
            <span>rank fusion — not a similarity</span>
            <span>{fusedRawLine(provenance)}</span>
          </p>
          <ProvenanceTable
            chunk={chunk}
            stages={packer.stages}
            budgetTokens={packer.budgetTokens}
          />
        </>
      )}
      {expanded ? (
        <div className="chunk-details">
          <p className="chunk-text">{chunk.text}</p>
          {!provenance && (
            <p className="raw-score">
              raw {chunk.rawScore.toFixed(3)} ({chunk.rawMetric})
            </p>
          )}
          {Object.keys(chunk.metadata).length > 0 && (
            <dl className="metadata">
              {Object.entries(chunk.metadata).map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{provenance ? formatPipelineValue(value) : formatValue(value)}</dd>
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

/** Chunks as the client previews them; `budget` is set for a run that selected by budget. */
export type PanelSelection = ChunkSelection & { budget?: BudgetPreview | undefined };

const APPROXIMATE_PREFIX = "Budget preview is approximate: ";

/** The executed partition, as the server returned it. */
function executedSelection(payload: InspectionPayload): PanelSelection {
  const { pipeline } = payload.metadata;
  const budgetTokens = payload.request.budgetTokens;
  if (pipeline && budgetTokens !== undefined) {
    const { chunks, accepted, rejected, cappedByTopK, ...budget } = selectByBudget(
      payload.retrievedChunks,
      budgetTokens,
      pipeline.pack,
      { executed: true },
    );
    return { chunks, accepted, rejected, cappedByTopK, budget: { ...budget, executed: true } };
  }
  return selectChunks(payload.retrievedChunks, payload.request);
}

export interface ChunksPanelProps {
  payload?: InspectionPayload | undefined;
  /** Chunks re-partitioned at the client threshold or budget; defaults to the executed partition. */
  selection?: PanelSelection | undefined;
  /** Client threshold; defaults to the executed threshold. */
  threshold?: number | undefined;
  onThresholdChange?: ((threshold: number) => void) | undefined;
  /** Budget-selecting runs: moving the budget slider. */
  onBudgetChange?: ((budgetTokens: number) => void) | undefined;
  /** Chunk behind the hovered or focused response sentence. */
  highlightedChunkId?: string | undefined;
}

export function ChunksPanel({
  payload,
  selection,
  threshold,
  onThresholdChange,
  onBudgetChange,
  highlightedChunkId,
}: ChunksPanelProps) {
  const shown = payload && (selection ?? executedSelection(payload));
  return (
    <section className="panel" aria-labelledby="chunks-title">
      <h2 id="chunks-title">
        Retrieved chunks {shown && <span className="count">{shown.accepted.length}</span>}
      </h2>
      {!payload || !shown ? (
        <p className="empty">Run a query to see retrieved chunks.</p>
      ) : shown.budget ? (
        <BudgetBody
          payload={payload}
          selection={shown}
          budget={shown.budget}
          onBudgetChange={onBudgetChange}
          highlightedChunkId={highlightedChunkId}
        />
      ) : (
        <PanelBody
          payload={payload}
          selection={shown}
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

/** Panel 1 for a run where a remote packer chose the chunks by token budget (ARCHITECTURE §18.9). */
function BudgetBody({
  payload,
  selection: { accepted, rejected },
  budget,
  onBudgetChange,
  highlightedChunkId,
}: {
  payload: InspectionPayload;
  selection: PanelSelection;
  budget: BudgetPreview;
  onBudgetChange?: ((budgetTokens: number) => void) | undefined;
  highlightedChunkId?: string | undefined;
}) {
  const pipeline = payload.metadata.pipeline!;
  const executedBudget = payload.request.budgetTokens!;
  // Beyond the tokens of every re-packable candidate nothing can change.
  const max = Math.max(
    Math.min(pipeline.budget.max, Math.ceil(budget.repackableTokens / BUDGET_STEP) * BUDGET_STEP),
    executedBudget,
    pipeline.budget.min,
  );
  const approximateReason = payload.metadata.warnings
    .find((w) => w.startsWith(APPROXIMATE_PREFIX))
    ?.slice(APPROXIMATE_PREFIX.length);
  const window =
    payload.metadata.generation?.contextWindow?.tokens ?? contextWindowFor(payload.request.model);
  // A stage with limit 0 is declared but not in use: no list, column, row or badge.
  const stages = stagesInUse(pipeline.stages);
  const lists = stages.map((stage) => `${stage.limit} ${stage.id}`).join(" + ");
  const packer: PackerDropContext = {
    stages,
    budgetTokens: budget.budgetTokens,
    nextInLine: budget.nextInLine,
  };
  const valueText = budgetValueText(budget.budgetTokens, accepted.length, budget.tokensUsed);
  return (
    <>
      <p className="pipeline-line">
        <Hybrid pipeline={pipeline} />
      </p>
      <BudgetAnnouncer budgetTokens={budget.budgetTokens} text={valueText} />
      <div className="retrieval-controls">
        <DecisionHistogram
          decisions={[
            ...accepted.map((chunk) => ({ score: chunk.score, packed: true })),
            ...rejected.map((chunk) => ({ score: chunk.score, packed: false })),
          ]}
        />
        {onBudgetChange && (
          <BudgetSlider
            value={budget.budgetTokens}
            min={pipeline.budget.min}
            max={max}
            packedCount={accepted.length}
            tokensUsed={budget.tokensUsed}
            onChange={onBudgetChange}
          />
        )}
        <PackingMeter packed={accepted} budget={budget} />
      </div>
      {pipeline.repack === "approximate" && !budget.executed && (
        <p className="hint-note">
          approximate — the client packer does not reproduce the remote packer for this run
          {approximateReason ? `: ${approximateReason}` : ""}. Re-run to have the remote pipeline
          pack at this budget.
        </p>
      )}
      {budget.everyCandidatePacked && (
        <p className="hint-note">
          Every candidate the pipeline returned is packed. The candidate lists are fixed by the
          remote pipeline ({lists}), so a larger budget cannot add chunks.
        </p>
      )}
      {budget.budgetTokens + payload.request.maxTokens > window && (
        <p className="hint-note">
          Advisory: a budget of {budget.budgetTokens} tokens plus a max output of{" "}
          {payload.request.maxTokens} tokens is more than the model&apos;s context window of{" "}
          {window} tokens. The budget is counted with the remote pipeline&apos;s tokeniser and the
          window with the model&apos;s, so the figures come from different tokenisers.
        </p>
      )}
      {accepted.length === 0 && <p className="empty">No chunk fits the budget.</p>}
      {accepted.map((chunk: RetrievedChunk) => (
        <ChunkCard
          key={chunk.id}
          chunk={chunk}
          injectedIndex={payload.prompt.includedChunkIds.indexOf(chunk.id)}
          highlighted={chunk.id === highlightedChunkId}
          packer={packer}
        />
      ))}
      <RejectedSection rejected={rejected} packer={packer} />
      <StageTable
        candidates={[...accepted, ...rejected]}
        stages={stages}
        tokensUsed={budget.tokensUsed}
        budgetTokens={budget.budgetTokens}
      />
    </>
  );
}

const ANNOUNCE_AFTER_MS = 500;

/** The slider's value text, also announced once the value settles. */
const budgetValueText = (budgetTokens: number, packed: number, used: number) =>
  `Budget ${budgetTokens} tokens, ${packed} chunk${packed === 1 ? "" : "s"} packed, ${used} tokens used`;

/**
 * A polite live region that speaks the re-pack summary once per settled budget, not once per key
 * press (WCAG 4.1.3). Silent until the budget first changes.
 */
function BudgetAnnouncer({ budgetTokens, text }: { budgetTokens: number; text: string }) {
  const [spoken, setSpoken] = useState("");
  const initial = useRef(budgetTokens);
  useEffect(() => {
    if (budgetTokens === initial.current && spoken === "") return;
    const timer = setTimeout(() => setSpoken(text), ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [budgetTokens, text, spoken]);
  return (
    <p className="visually-hidden" aria-live="polite">
      {spoken}
    </p>
  );
}

type PipelineInfo = NonNullable<InspectionPayload["metadata"]["pipeline"]>;

const joinWords = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/**
 * One line naming the stages in use and the fusion; the first place Panel 1 uses BM25 and RRF.
 * A stage with limit 0 is named as declared but not in use, never as a list of 0.
 */
function Hybrid({ pipeline }: { pipeline: PipelineInfo }) {
  const used = stagesInUse(pipeline.stages);
  const unused = pipeline.stages.filter((stage) => !used.includes(stage));
  const boosts = pipeline.fusion.boosts.map((name) => `${name} boost`).join(" and ");
  const fusion = (
    <>
      <Abbr>RRF</Abbr>
      {pipeline.fusion.k !== undefined ? ` (k = ${pipeline.fusion.k})` : ""}
      {boosts ? ` with a ${boosts}` : ""}
    </>
  );
  const notInUse =
    unused.length > 0
      ? ` The ${joinWords(unused.map((stage) => stage.kind))} stage${unused.length > 1 ? "s are" : " is"} declared but not in use (limit 0).`
      : "";
  if (used.length === 0) {
    return <>No retrieval list is in use: every stage is declared with limit 0.</>;
  }
  const lists = used.map((stage, i) => (
    <span key={stage.id}>
      {i > 0 && (i === used.length - 1 ? " and " : ", ")}a {stage.kind} list (
      <MetricName stage={stage} />, top {stage.limit})
    </span>
  ));
  if (used.length === 1) {
    return (
      <>
        {kindName(used[0]!)}-only retrieval: {lists}, ranked by {fusion}, then packed into the
        budget.{notInUse}
      </>
    );
  }
  return (
    <>
      Hybrid retrieval: {lists}, fused by {fusion}, then packed into the budget.{notInUse}
    </>
  );
}
