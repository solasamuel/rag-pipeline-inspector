import { useId } from "react";
import type { KeyboardEvent } from "react";

export const BUDGET_STEP = 50;
const LARGE_STEP = 200;

/**
 * Client-side budget for a run that selected by budget (ARCHITECTURE §18.8): moving it re-packs the
 * returned candidates with the shared packer, without a request.
 */
export function BudgetSlider({
  value,
  min,
  max,
  packedCount,
  tokensUsed,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  packedCount: number;
  tokensUsed: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next)));
  // Handled here rather than natively so steps are identical in every browser.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.shiftKey ? LARGE_STEP : BUDGET_STEP;
    const next: Record<string, number> = {
      ArrowRight: value + step,
      ArrowUp: value + step,
      ArrowLeft: value - step,
      ArrowDown: value - step,
      PageUp: value + LARGE_STEP,
      PageDown: value - LARGE_STEP,
      Home: min,
      End: max,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    onChange(clamp(next[event.key]!));
  };

  return (
    <div className="budget-slider">
      <label htmlFor={id}>Budget (tokens)</label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={BUDGET_STEP}
        value={value}
        aria-valuetext={`Budget ${value} tokens, ${packedCount} chunk${packedCount === 1 ? "" : "s"} packed, ${tokensUsed} tokens used`}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        onKeyDown={onKeyDown}
      />
      <output htmlFor={id}>{value}</output>
    </div>
  );
}
