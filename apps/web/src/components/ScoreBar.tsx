import { useId } from "react";
import type { ScoreMetric } from "@rpi/shared";

/**
 * A chunk's 0–1 score. A rank fusion score is relative to its run, not a similarity, so it is
 * labelled as such visibly and to assistive technology (ARCHITECTURE §18.6).
 */
export function ScoreBar({ score, kind }: { score: number; kind?: ScoreMetric | undefined }) {
  const labelId = useId();
  const fused = kind === "rank_fusion";
  return (
    <span className={fused ? "score score-fused" : "score"}>
      {fused && (
        <span id={labelId} className="score-label">
          Relative fused score
        </span>
      )}
      <span
        className="score-bar"
        role="meter"
        {...(fused ? { "aria-labelledby": labelId } : { "aria-label": "Score" })}
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={1}
      >
        <span className="score-fill" style={{ width: `${score * 100}%` }} />
      </span>
      <span className="score-value">{score.toFixed(2)}</span>
    </span>
  );
}
