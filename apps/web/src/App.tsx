import { useEffect, useMemo, useState } from "react";
import { QUERY_DEFAULTS, buildPreview } from "@rpi/shared";
import type { AdapterSummary } from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "./api/client";
import { ErrorBanner, RunSummary } from "./components/Banners";
import { ChunksPanel } from "./components/ChunksPanel";
import { PromptPanel } from "./components/PromptPanel";
import { QueryBar } from "./components/QueryBar";
import { ResponsePanel } from "./components/ResponsePanel";
import { toRunError, useInspectionRunner } from "./state/inspection";
import type { RunError } from "./state/inspection";

export function App({ api }: { api: ApiClient }) {
  const { state, run, cancel } = useInspectionRunner(api);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [defaults, setDefaults] = useState<ServerDefaults>();
  const [loadError, setLoadError] = useState<RunError>();

  useEffect(() => {
    let active = true;
    Promise.all([api.getAdapters(), api.getDefaults()])
      .then(([a, d]) => {
        if (!active) return;
        setAdapters(a);
        setDefaults(d);
      })
      .catch((error: unknown) => active && setLoadError(toRunError(error)));
    return () => {
      active = false;
    };
  }, [api]);

  // One threshold for the query bar and the slider; the slider previews it client-side.
  const [thresholdInput, setThresholdInput] = useState<string>();
  const thresholdText = thresholdInput ?? String(defaults?.threshold ?? QUERY_DEFAULTS.threshold);
  const { payload } = state;
  const clientThreshold = payload ? parseThreshold(thresholdText, payload.request.threshold) : 0;
  const preview = useMemo(
    () =>
      payload &&
      buildPreview(payload, {
        threshold: clientThreshold,
        systemPromptTemplate: payload.request.systemPromptTemplate,
        chunkOrdering: payload.request.chunkOrdering,
      }),
    [payload, clientThreshold],
  );

  const error = state.error ?? loadError;
  return (
    <div className="app">
      <header className="app-header">
        <h1>RAG Pipeline Inspector</h1>
        <QueryBar
          adapters={adapters}
          defaults={defaults}
          running={state.status === "running"}
          threshold={thresholdText}
          onThresholdChange={setThresholdInput}
          onRun={run}
          onCancel={cancel}
        />
      </header>
      {error && <ErrorBanner error={error} />}
      {state.payload && <RunSummary payload={state.payload} />}
      <main className="panels">
        <ChunksPanel
          payload={payload}
          selection={preview}
          threshold={clientThreshold}
          onThresholdChange={(t) => setThresholdInput(String(t))}
        />
        <PromptPanel payload={payload} prompt={preview?.prompt} />
        <ResponsePanel payload={state.payload} running={state.status === "running"} />
      </main>
    </div>
  );
}

/** The typed threshold if it is a number in [0, 1], else the executed one. */
function parseThreshold(text: string, fallback: number): number {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : fallback;
}
