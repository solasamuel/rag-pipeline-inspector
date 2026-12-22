/** Shown while the preview differs from the executed run, so it is never mistaken for it. */
export function DriftBanner({
  descriptions,
  target = "what was sent to Claude",
  running,
  onRerun,
  onRevert,
}: {
  descriptions: string[];
  /** What the preview is not, e.g. "what the remote pipeline packed". */
  target?: string;
  running: boolean;
  onRerun: () => void;
  onRevert: () => void;
}) {
  return (
    <div className="drift-banner" role="status">
      <p>
        <strong>Preview</strong> — not {target}: {descriptions.join("; ")}.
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
