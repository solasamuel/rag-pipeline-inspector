import { useState } from "react";
import type { HistoryEntry } from "../state/history";

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** Saved inspections, newest first, with restore and a confirmed clear. */
export function HistoryDrawer({
  entries,
  onRestore,
  onClear,
}: {
  entries: HistoryEntry[];
  onRestore: (entry: HistoryEntry) => void;
  onClear: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="history-drawer" aria-label="History">
      <div className="history-header">
        <h2>History</h2>
        {entries.length > 0 &&
          (confirming ? (
            <div className="history-confirm" role="group" aria-label="Confirm clearing history">
              <span>Delete all {entries.length} saved inspections?</span>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  onClear();
                  setConfirming(false);
                }}
              >
                Delete
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Clear history
            </button>
          ))}
      </div>
      {entries.length === 0 ? (
        <p className="empty">Completed runs are saved here, up to the last 10.</p>
      ) : (
        <ol className="history-list">
          {entries.map((entry) => {
            const { payload } = entry;
            const accepted = payload.retrievedChunks.filter((c) => !c.rejected).length;
            return (
              <li key={payload.id}>
                <div className="history-entry">
                  <q>{payload.query}</q>
                  <span className="history-meta">
                    {payload.request.adapterId} · {formatTime(entry.savedAt)} · {accepted} accepted
                    · threshold {payload.request.threshold.toFixed(2)}
                  </span>
                </div>
                <button type="button" onClick={() => onRestore(entry)}>
                  Restore
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
