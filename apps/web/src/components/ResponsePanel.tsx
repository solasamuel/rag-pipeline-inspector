import type { InspectionPayload } from "@rpi/shared";

export function ResponsePanel({
  payload,
  running = false,
  stale = false,
}: {
  payload?: InspectionPayload | undefined;
  running?: boolean;
  /** The preview has drifted, so this response answers a different prompt. */
  stale?: boolean;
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
          {response.text && <p className="response-text">{response.text}</p>}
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
