import type { KeyboardEvent } from "react";

const STEP = 0.05;
const LARGE_STEP = 0.1;

const clamp = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

/** Client-side threshold: moving it re-partitions the payload's candidates without a request. */
export function ThresholdSlider({
  value,
  includedCount,
  onChange,
}: {
  value: number;
  includedCount: number;
  onChange: (value: number) => void;
}) {
  // Handled here rather than natively so steps are identical in every browser (Shift = 0.1).
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.shiftKey ? LARGE_STEP : STEP;
    const next: Record<string, number> = {
      ArrowRight: value + step,
      ArrowUp: value + step,
      ArrowLeft: value - step,
      ArrowDown: value - step,
      PageUp: value + LARGE_STEP,
      PageDown: value - LARGE_STEP,
      Home: 0,
      End: 1,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    onChange(clamp(next[event.key]!));
  };

  return (
    <label className="threshold-slider">
      <span>Threshold</span>
      <input
        type="range"
        min={0}
        max={1}
        step={STEP}
        value={value}
        aria-valuetext={`Threshold ${value.toFixed(2)}, ${includedCount} chunk${includedCount === 1 ? "" : "s"} included`}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        onKeyDown={onKeyDown}
      />
      <output>{value.toFixed(2)}</output>
    </label>
  );
}
