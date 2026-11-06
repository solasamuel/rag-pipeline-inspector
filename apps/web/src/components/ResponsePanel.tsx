import { summariseAttribution } from "@rpi/shared";
import type { InspectionPayload } from "@rpi/shared";
import { colourFor } from "../attribution-palette";
import { AttributedText } from "./AttributedText";

const STATUS_NOTES = {
  partial: "Attribution incomplete — Claude pass unavailable; showing direct quotes only",
  failed: "Attribution failed — the Claude pass was unavailable and no direct quotes were found",
} as const;

function Attribution({
  payload,
  onActiveChunk,
}: {
  payload: InspectionPayload;
  onActiveChunk?: ((chunkId: string | undefined) => void) | undefined;
}) {
  const { response, prompt, retrievedChunks } = payload;
  const sources = new Map(retrievedChunks.map((c) => [c.id, c.source]));
  const sourceOf = (id: string) => sources.get(id) ?? id;
  const summary = summariseAttribution(response.attribution);
  const total = response.attribution.length;
  const status = response.attributionStatus;
  return (
    <>
      <AttributedText
        text={response.text}
        attribution={response.attribution}
        sourceOf={sourceOf}
        {...(onActiveChunk ? { onActiveChunk } : {})}
      />
      <div className="attribution-summary">
        <p className="summary-line">
          {summary.attributed}/{total} sentences attributed · {summary.modelKnowledge} from model
          knowledge
        </p>
        {prompt.includedChunkIds.length > 0 && summary.attributed / total < 0.5 && (
          <p className="low-grounding">
            Low grounding: most of this answer is not supported by the retrieved chunks.
          </p>
        )}
        {(status === "partial" || status === "failed") && (
          <p className="attribution-status">{STATUS_NOTES[status]}</p>
        )}
        <ul className="attribution-legend" aria-label="Attribution legend">
          {prompt.includedChunkIds.map((id, i) => (
            <li key={id}>
              <span className="swatch" style={{ background: colourFor(i) }} aria-hidden="true" />[
              {i + 1}] {sourceOf(id)} · {summary.perChunk[id] ?? 0}
            </li>
          ))}
          <li>
            <span className="swatch model-knowledge-swatch" aria-hidden="true" />
            model knowledge · {summary.modelKnowledge}
          </li>
        </ul>
        <p className="disclaimer">
          Attribution is approximate — LLMs paraphrase and combine sources.
        </p>
      </div>
    </>
  );
}

export function ResponsePanel({
  payload,
  running = false,
  stale = false,
  onActiveChunk,
}: {
  payload?: InspectionPayload | undefined;
  running?: boolean;
  /** The preview has drifted, so this response answers a different prompt. */
  stale?: boolean;
  /** Reports the chunk behind the hovered or focused sentence, to highlight it in Panel 1. */
  onActiveChunk?: (chunkId: string | undefined) => void;
}) {
  const response = payload?.response;
  return (
    <section
      className={stale && response ? "panel stale" : "panel"}
      aria-labelledby="response-title"
      aria-busy={running}
      data-stale={stale && response ? "true" : undefined}
    >
      <h2 id="response-title">Response</h2>
      {stale && response && <p className="stale-note">Response generated with previous settings</p>}
      {!response ? (
        <p className="empty">{running ? "Generating…" : "Claude's response appears here."}</p>
      ) : (
        <>
          {response.error && (
            <div className="stage-error" role="alert">
              <strong>{response.error.code}</strong> {response.error.message}
              {response.error.hint && <p className="hint">{response.error.hint}</p>}
            </div>
          )}
          {running && !response.text && !response.error && <p className="empty">Generating…</p>}
          {response.text && response.attribution.length > 0 ? (
            <Attribution payload={payload} onActiveChunk={onActiveChunk} />
          ) : (
            response.text && (
              <p className="response-text" data-testid="response-text">
                {response.text}
              </p>
            )
          )}
          <dl className="response-meta" aria-label="Response details">
            <div>
              <dt>Model</dt>
              <dd>{response.model}</dd>
            </div>
            <div>
              <dt>Tokens</dt>
              <dd>
                {response.inputTokens.toLocaleString("en-GB")} in ·{" "}
                {response.outputTokens.toLocaleString("en-GB")} out
              </dd>
            </div>
            <div>
              <dt>Stop reason</dt>
              <dd>{response.stopReason ?? "—"}</dd>
            </div>
            <div>
              <dt>Timing</dt>
              <dd>
                search {Math.round(payload.metadata.searchDurationMs)} ms · generation{" "}
                {Math.round(payload.metadata.generationDurationMs)} ms
              </dd>
            </div>
          </dl>
        </>
      )}
    </section>
  );
}
