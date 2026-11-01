import { contextUsage } from "@rpi/shared";
import type { TokenBreakdown as Breakdown } from "@rpi/shared";

const formatNumber = (n: number) => n.toLocaleString("en-GB");

function formatDelta(actual: number, estimate: number): string {
  if (estimate === 0) return "";
  const percent = ((actual - estimate) / estimate) * 100;
  return ` (${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%)`;
}

export interface TokenBreakdownProps {
  estimate: number;
  breakdown: Breakdown;
  chunks: { chunkId: string; tokenEstimate: number }[];
  model: string;
  /** Claude's reported input tokens; only meaningful for the executed prompt. */
  actualInputTokens?: number | undefined;
}

/** Approximate token counts per section, the real count after a run, and context-window use. */
export function TokenBreakdown({
  estimate,
  breakdown,
  chunks,
  model,
  actualInputTokens,
}: TokenBreakdownProps) {
  const { window, fraction, warn } = contextUsage(estimate, model);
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
      <div
        className="context-gauge"
        role="meter"
        aria-label="Context window"
        aria-valuenow={estimate}
        aria-valuemin={0}
        aria-valuemax={window}
        data-warning={warn ? "true" : undefined}
      >
        <span className="context-fill" style={{ width: `${Math.min(1, fraction) * 100}%` }} />
      </div>
      <p className={warn ? "gauge-label gauge-warning" : "gauge-label"}>
        {percent} of the {formatNumber(window)}-token context window ({model})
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
