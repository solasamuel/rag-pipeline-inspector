import type { InspectionPayload } from "@rpi/shared";
import type { RunError } from "../state/inspection";

export function ErrorBanner({ error }: { error: RunError }) {
  return (
    <div className="error-banner" role="alert">
      <strong>{error.code}</strong> {error.message}
      {error.hint && <p className="hint">{error.hint}</p>}
      {error.requestId && <p className="request-id">Request ID: {error.requestId}</p>}
    </div>
  );
}

export function RunSummary({ payload }: { payload: InspectionPayload }) {
  return (
    <div className="run-summary">
      <p>
        Inspected <q>{payload.query}</q> via {payload.request.adapterId} (
        {payload.metadata.adapterName}) · top {payload.request.topK} · threshold{" "}
        {payload.request.threshold.toFixed(2)}
      </p>
      {payload.metadata.warnings.length > 0 && (
        <ul className="warnings" aria-label="Warnings">
          {payload.metadata.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
