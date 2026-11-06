import { useEffect, useId, useRef } from "react";

/** Confirms an export after saying what the file contains (ARCHITECTURE §12.2). */
export function ExportDialog({
  query,
  onDownload,
  onCancel,
}: {
  query: string;
  onDownload: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const download = useRef<HTMLButtonElement>(null);
  useEffect(() => download.current?.focus(), []);
  return (
    <div className="dialog-backdrop">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      >
        <h2 id={titleId}>Export inspection</h2>
        <p>
          Saves the inspection of <q>{query}</q> as a JSON file you can import later or share.
        </p>
        <p className="dialog-warning">
          This file may contain customer data: the retrieved chunk text, the full prompt and
          Claude&apos;s answer. Share it only with people allowed to see that data. API keys are
          never included.
        </p>
        <div className="dialog-actions">
          <button ref={download} type="button" onClick={onDownload}>
            Download JSON
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
