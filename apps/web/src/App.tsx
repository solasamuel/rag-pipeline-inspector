import { useEffect, useState } from "react";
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

  const error = state.error ?? loadError;
  return (
    <div className="app">
      <header className="app-header">
        <h1>RAG Pipeline Inspector</h1>
        <QueryBar
          adapters={adapters}
          defaults={defaults}
          running={state.status === "running"}
          onRun={run}
          onCancel={cancel}
        />
      </header>
      {error && <ErrorBanner error={error} />}
      {state.payload && <RunSummary payload={state.payload} />}
      <main className="panels">
        <ChunksPanel payload={state.payload} />
        <PromptPanel payload={state.payload} />
        <ResponsePanel payload={state.payload} running={state.status === "running"} />
      </main>
    </div>
  );
}
