import { useEffect, useMemo, useState } from "react";
import { QUERY_DEFAULTS, buildPreview, detectDrift } from "@rpi/shared";
import type { ClientSettings, InspectionPayload } from "@rpi/shared";
import type { AdapterSummary } from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "./api/client";
import { ErrorBanner, RunSummary } from "./components/Banners";
import { ChunksPanel } from "./components/ChunksPanel";
import { DriftBanner } from "./components/DriftBanner";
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
  const settings = useMemo<ClientSettings | undefined>(
    () =>
      payload && {
        threshold: clientThreshold,
        // Template and ordering editors arrive in M3 (FT-06.03, FT-06.04).
        systemPromptTemplate: payload.request.systemPromptTemplate,
        chunkOrdering: payload.request.chunkOrdering,
      },
    [payload, clientThreshold],
  );
  const preview = useMemo(
    () => payload && settings && buildPreview(payload, settings),
    [payload, settings],
  );
  const drift = payload && settings ? detectDrift(payload.request, settings) : undefined;

  const rerun = () => {
    if (!payload || !settings) return;
    const { adapterId, topK, model, maxTokens, attribution } = payload.request;
    void run({ query: payload.query, adapterId, topK, model, maxTokens, attribution, ...settings });
  };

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
        <PromptPanel
          payload={payload}
          prompt={preview?.prompt}
          driftBanner={
            payload &&
            settings &&
            drift?.drifted && (
              <DriftBanner
                descriptions={describeDrift(payload, settings, drift.reasons)}
                running={state.status === "running"}
                onRerun={rerun}
                onRevert={() => setThresholdInput(String(payload.request.threshold))}
              />
            )
          }
        />
        <ResponsePanel
          payload={payload}
          running={state.status === "running"}
          stale={drift?.drifted ?? false}
        />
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

function describeDrift(
  payload: InspectionPayload,
  settings: ClientSettings,
  reasons: readonly string[],
): string[] {
  const { request } = payload;
  return reasons.map((reason) => {
    switch (reason) {
      case "threshold":
        return `threshold ${settings.threshold.toFixed(2)} (ran with ${request.threshold.toFixed(2)})`;
      case "template":
        return "system prompt template edited";
      default:
        return `chunk ordering ${settings.chunkOrdering} (ran with ${request.chunkOrdering})`;
    }
  });
}
