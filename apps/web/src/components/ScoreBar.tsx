export function ScoreBar({ score }: { score: number }) {
  return (
    <span className="score">
      <span
        className="score-bar"
        role="meter"
        aria-label="Score"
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
