import type { BudgetPreview, RetrievedChunk } from "@rpi/shared";

const WIDTH = 100;

/**
 * The packed chunks' tokens against the budget, one segment per chunk in pack order, and the next
 * chunk in line with its shortfall in words (ARCHITECTURE §18.8). Token counts are the remote
 * pipeline's own.
 */
export function PackingMeter({
  packed,
  budget,
}: {
  /** In pack order. */
  packed: readonly RetrievedChunk[];
  budget: BudgetPreview;
}) {
  const scale = WIDTH / Math.max(budget.budgetTokens, budget.tokensUsed, 1);
  const widths = packed.map((chunk) => chunk.provenance!.pack.tokens * scale);
  const offsets = widths.map((_, i) => widths.slice(0, i).reduce((sum, w) => sum + w, 0));
  const x = widths.reduce((sum, w) => sum + w, 0);
  const next = budget.nextInLine;
  return (
    <div className="packing-meter">
      <svg
        role="list"
        aria-label="Packing meter"
        viewBox={`0 0 ${WIDTH} 10`}
        preserveAspectRatio="none"
        className="packing-meter-bar"
      >
        {packed.map((chunk, i) => (
          <rect
            key={chunk.id}
            role="listitem"
            aria-label={`[${i + 1}] ${chunk.source}: ${chunk.provenance!.pack.tokens} tokens`}
            className="packing-segment"
            x={offsets[i]}
            y={0}
            width={Math.max(widths[i]! - 0.4, 0.2)}
            height={10}
          />
        ))}
        {next && (
          <rect
            aria-hidden="true"
            className="packing-next"
            x={Math.min(x, WIDTH - 1)}
            y={0.5}
            width={Math.max(Math.min(next.chunk.provenance!.pack.tokens * scale, WIDTH - x), 1)}
            height={9}
          />
        )}
      </svg>
      <p className="packing-total">
        {budget.tokensUsed} / {budget.budgetTokens} tokens
      </p>
      {next ? (
        <p className="packing-next-text">
          {next.chunk.source} ({next.chunk.provenance!.pack.tokens} tokens): next in line needs{" "}
          {next.shortfall} more tokens
        </p>
      ) : (
        <p className="packing-next-text">
          No chunk was left out by the budget: every candidate is packed.
        </p>
      )}
    </div>
  );
}
