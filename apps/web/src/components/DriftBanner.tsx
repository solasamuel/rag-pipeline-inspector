/** Shown while the preview differs from the executed run, so it is never mistaken for it. */
export function DriftBanner({
  descriptions,
  running,
  onRerun,
  onRevert,
}: {
  descriptions: string[];
  running: boolean;
  onRerun: () => void;
  onRevert: () => void;
}) {
  return (
    <div className="drift-banner" role="status">
      <p>
        <strong>Preview</strong> — not what was sent to Claude: {descriptions.join("; ")}.
      </p>
      <div className="drift-actions">
        <button type="button" onClick={onRerun} disabled={running}>
          Re-run with these settings
        </button>
        <button type="button" onClick={onRevert}>
          Revert to executed
        </button>
      </div>
    </div>
  );
}
