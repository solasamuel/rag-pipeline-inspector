import { CONTEXT_WARNING_FRACTION, contextWindowFor } from "@rpi/shared";
import type { GenerationInfo, TokenBreakdown as Breakdown, TokenFigure } from "@rpi/shared";

const formatNumber = (n: number) => n.toLocaleString("en-GB");

function formatPercent(actual: number, estimate: number): string {
  const percent = ((actual - estimate) / estimate) * 100;
  return `${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%`;
}

function formatDelta(actual: number, estimate: number): string {
  return estimate === 0 ? "" : ` (${formatPercent(actual, estimate)})`;
}

export interface ExactCount {
  /** Claude's count for the prompt currently shown, once known. */
  value?: number | undefined;
  counting?: boolean | undefined;
  error?: string | undefined;
  /** Set when counting is unavailable, e.g. no API key on the server. */
  disabledReason?: string | undefined;
  onCount: () => void;
}

export interface TokenBreakdownProps {
  estimate: number;
  breakdown: Breakdown;
  chunks: { chunkId: string; tokenEstimate: number }[];
  model: string;
  /** Claude's reported input tokens; only meaningful for the executed prompt. */
  actualInputTokens?: number | undefined;
  exact?: ExactCount | undefined;
  /** The provider's count of the executed prompt, for headroom (§19.3). */
  figure?: TokenFigure | undefined;
  /** The provider's context window, in place of the static map (§19.3). */
  window?: GenerationInfo["contextWindow"];
}

const WINDOW_SOURCE = { props: "from the server", config: "from configuration" } as const;

/** A token figure in words, with its source beside the number (§19.8). */
function figureText(figure: TokenFigure): string | undefined {
  switch (figure.source) {
    case "provider-tokeniser":
      return `${formatNumber(figure.tokens)} tokens by the server's tokeniser, not counting the tokens its chat template adds`;
    case "estimate":
      return `≈${formatNumber(figure.tokens)} tokens · server tokeniser unavailable`;
    default:
      return undefined;
  }
}

/** Approximate token counts per section, the real count after a run, and context-window use. */
export function TokenBreakdown({
  estimate,
  breakdown,
  chunks,
  model,
  actualInputTokens,
  exact,
  figure,
  window: providerWindow,
}: TokenBreakdownProps) {
  // One source per question: the provider's count and window when it has them, else the estimate.
  const used = figure?.tokens ?? estimate;
  const window = providerWindow?.tokens ?? contextWindowFor(model);
  const fraction = used / window;
  const warn = fraction > CONTEXT_WARNING_FRACTION;
  const figureLine = figure && figureText(figure);
  const percent = fraction < 0.01 ? "<1%" : `${Math.round(fraction * 100)}%`;
  const summary =
    `≈${formatNumber(estimate)} tokens · system ≈${formatNumber(breakdown.system)}` +
    ` · chunks ≈${formatNumber(breakdown.chunks)} · query ≈${formatNumber(breakdown.query)}` +
    (actualInputTokens
      ? ` · actual ${formatNumber(actualInputTokens)}${formatDelta(actualInputTokens, estimate)}`
      : "");
  return (
    <div className="tokens">
      <p className="token-breakdown" aria-label="Token breakdown">
        {summary}
      </p>
      {figureLine && <p className="token-figure">{figureLine}</p>}
      {exact && (
        <p className="exact-count">
          <button
            type="button"
            onClick={exact.onCount}
            disabled={Boolean(exact.disabledReason) || exact.counting}
            aria-busy={exact.counting || undefined}
            title={exact.disabledReason ?? "Ask Claude for the exact input token count"}
          >
            Count exactly
          </button>{" "}
          {exact.value !== undefined && (
            <span>
              exact {formatNumber(exact.value)} ({formatPercent(exact.value, estimate)} vs estimate)
            </span>
          )}
          {exact.error && <span className="exact-error">Exact count failed: {exact.error}</span>}
        </p>
      )}
      <div
        className="context-gauge"
        role="meter"
        aria-label="Context window"
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={window}
        data-warning={warn ? "true" : undefined}
      >
        <span className="context-fill" style={{ width: `${Math.min(1, fraction) * 100}%` }} />
      </div>
      <p className={warn ? "gauge-label gauge-warning" : "gauge-label"}>
        {percent} of the {formatNumber(window)}-token context window (
        {providerWindow ? WINDOW_SOURCE[providerWindow.source] : model})
        {warn && " — consider fewer or shorter chunks"}
      </p>
      {chunks.length > 0 && (
        <details className="per-chunk">
          <summary>Per chunk</summary>
          <ul>
            {chunks.map((c) => (
              <li key={c.chunkId}>
                {c.chunkId} ≈{formatNumber(c.tokenEstimate)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
