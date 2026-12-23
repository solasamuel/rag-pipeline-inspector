import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CHAIN_EVENTS_FILE,
  QUERY_DEFAULTS,
  RESEARCH_BANNER,
  buildPreview,
  detectDrift,
  observeRun,
} from "@rpi/shared";
import type { PlantedCanary } from "@rpi/shared";
import type { ChunkOrdering, ClientSettings, InspectionPayload, QueryRequest } from "@rpi/shared";
import type { AdapterSummary, AttributionOptions } from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "./api/client";
import { ErrorBanner, RunSummary } from "./components/Banners";
import { Glossary } from "./components/Glossary";
import { HistoryDrawer } from "./components/HistoryDrawer";
import { ChunksPanel } from "./components/ChunksPanel";
import { CompareView } from "./components/CompareView";
import { ExportDialog } from "./components/ExportDialog";
import { DriftBanner } from "./components/DriftBanner";
import { Onboarding, SAMPLE_QUERY } from "./components/Onboarding";
import { OrderingViz } from "./components/OrderingViz";
import { PromptPanel } from "./components/PromptPanel";
import { QueryBar } from "./components/QueryBar";
import { ResponsePanel } from "./components/ResponsePanel";
import { ResearchReport } from "./components/ResearchReport";
import { ResearchBatch } from "./components/ResearchBatch";
import { TemplateEditor } from "./components/TemplateEditor";
import { browserStorage, createHistoryStore } from "./state/history";
import type { HistoryEntry, HistoryResult } from "./state/history";
import { toRunError, useInspectionRunner } from "./state/inspection";
import { downloadBlob, downloadInspection, parseInspectionFile } from "./state/transfer";
import type { RunError } from "./state/inspection";

export function App({ api }: { api: ApiClient }) {
  const [historyStore] = useState(() => createHistoryStore({ storage: browserStorage() }));
  const [history, setHistory] = useState<HistoryResult>(() => historyStore.load());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importError, setImportError] = useState<string>();
  const importInput = useRef<HTMLInputElement>(null);
  const saveToHistory = useCallback(
    (completed: InspectionPayload) => setHistory(historyStore.add(completed)),
    [historyStore],
  );
  const { state, run, cancel, load } = useInspectionRunner(api, saveToHistory);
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

  // Adapters connect lazily; one picked before its first run is connected now, so its
  // capabilities (such as selecting by budget) shape the controls before the run.
  const connectOnSelect = (id: string) => {
    if (adapters.find((a) => a.id === id)?.status !== "unconnected") return;
    const update = (next: AdapterSummary) =>
      setAdapters((list) => list.map((a) => (a.id === id ? next : a)));
    update({ ...adapters.find((a) => a.id === id)!, status: "connecting" });
    api
      .connectAdapter(id)
      .then(update, (error: unknown) =>
        setAdapters((list) =>
          list.map((a) =>
            a.id === id ? { ...a, status: "error", error: toRunError(error).message } : a,
          ),
        ),
      );
  };

  // One threshold for the query bar and the slider; the slider previews it client-side.
  const [thresholdInput, setThresholdInput] = useState<string>();
  const thresholdText = thresholdInput ?? String(defaults?.threshold ?? QUERY_DEFAULTS.threshold);
  const { payload } = state;
  const research = defaults?.research === true;
  // Research mode: the canary registry of the run's target, fetched once per finished run.
  const [registry, setRegistry] = useState<{
    payloadId: string;
    canaries?: PlantedCanary[];
    error?: string;
  }>();
  useEffect(() => {
    if (!research || !payload || state.status === "running" || !api.researchCanaries) return;
    let live = true;
    const payloadId = payload.id;
    api.researchCanaries(payload.request.adapterId).then(
      (canaries) => live && setRegistry({ payloadId, canaries }),
      (error: unknown) =>
        live &&
        setRegistry({ payloadId, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [api, research, payload, state.status]);
  const researchReport =
    research && payload && registry?.payloadId === payload.id && registry.canaries
      ? observeRun(payload, registry.canaries)
      : undefined;
  const clientThreshold = payload ? parseThreshold(thresholdText, payload.request.threshold) : 0;
  // The edited template persists across reloads; unset means "whatever the run used".
  const [templateInput, setTemplateInput] = useState<string | undefined>(loadTemplate);
  const [orderingInput, setOrderingInput] = useState<ChunkOrdering>();
  // A run that selected by budget is previewed at a client budget; unset means the executed one.
  // It belongs to one payload: a new run or a loaded one starts at its own executed budget.
  const [budgetChoice, setBudgetChoice] = useState<{ payloadId: string; value: number }>();
  const executedBudget = payload?.metadata.pipeline ? payload.request.budgetTokens : undefined;
  const budgetInput =
    payload && budgetChoice?.payloadId === payload.id ? budgetChoice.value : undefined;
  const setBudgetInput = (value: number | undefined) =>
    setBudgetChoice(payload && value !== undefined ? { payloadId: payload.id, value } : undefined);
  // Remounting the editor discards an edit still waiting out its debounce.
  const [editorRevision, setEditorRevision] = useState(0);
  const [activeChunk, setActiveChunk] = useState<string>();
  /** Pass 2 chosen in Panel 3 for the next run; unset sends the server's default (§19.4). */
  const [llmPass, setLlmPass] = useState<AttributionOptions["llmPass"]>();
  const [query, setQuery] = useState("");
  const template =
    templateInput ??
    payload?.request.systemPromptTemplate ??
    defaults?.systemPromptTemplate ??
    QUERY_DEFAULTS.systemPromptTemplate;
  const ordering =
    orderingInput ?? payload?.request.chunkOrdering ?? defaults?.chunkOrdering ?? "score";
  const changeTemplate = useCallback((text: string) => {
    setTemplateInput(text);
    saveTemplate(text);
  }, []);

  const settings = useMemo<ClientSettings | undefined>(
    () =>
      payload && {
        threshold: clientThreshold,
        systemPromptTemplate: template,
        chunkOrdering: ordering,
        ...(executedBudget !== undefined ? { budgetTokens: budgetInput ?? executedBudget } : {}),
      },
    [payload, clientThreshold, template, ordering, executedBudget, budgetInput],
  );
  const preview = useMemo(
    () => payload && settings && buildPreview(payload, settings),
    [payload, settings],
  );
  const drift = payload && settings ? detectDrift(payload.request, settings) : undefined;

  // An exact count belongs to one prompt text; any change to the shown prompt invalidates it.
  const [exact, setExact] = useState<ExactCountState>();
  const promptKey = preview && `${preview.prompt.systemPrompt}\u0000${preview.prompt.userMessage}`;
  const exactForPrompt = exact && exact.key === promptKey ? exact : undefined;
  const countExactly = async () => {
    // A skipped run's chunks may not go to Claude, and counting would send them.
    if (!preview || !payload || !promptKey || payload.response.skipped) return;
    const key = promptKey;
    setExact({ key, counting: true });
    const settle = (next: ExactCountState) =>
      setExact((current) => (current?.key === key ? next : current));
    try {
      const { inputTokens } = await api.countTokens({
        system: preview.prompt.systemPrompt,
        user: preview.prompt.userMessage,
        model: payload.request.model,
      });
      settle({ key, value: inputTokens });
    } catch (error) {
      settle({ key, error: toRunError(error).message });
    }
  };

  const rerun = () => {
    if (!payload || !settings) return;
    const { adapterId, topK, model, maxTokens, attribution } = payload.request;
    void run({ query: payload.query, adapterId, topK, model, maxTokens, attribution, ...settings });
  };
  // Runs from the query bar use the edited template and ordering too. A budget-selecting adapter
  // injects in pack order unless the user picked another ordering (ARCHITECTURE §18.7); pack order
  // means nothing to a threshold adapter.
  const runFromBar = (request: QueryRequest) => {
    const byBudget =
      adapters.find((a) => a.id === request.adapterId)?.capabilities?.selection === "budget";
    const chunkOrdering = byBudget
      ? orderingInput
      : ordering === "pipeline"
        ? (defaults?.chunkOrdering ?? "score")
        : ordering;
    return run({
      ...request,
      systemPromptTemplate: template,
      ...(chunkOrdering !== undefined ? { chunkOrdering } : {}),
      ...(llmPass !== undefined ? { attribution: { enabled: true, llmPass } } : {}),
    });
  };
  const trySample = () => {
    setQuery(SAMPLE_QUERY);
    void runFromBar({
      query: SAMPLE_QUERY,
      adapterId: "sample",
      topK: defaults?.topK ?? QUERY_DEFAULTS.topK,
      threshold: Number(thresholdText),
    });
  };
  const revert = () => {
    if (!payload) return;
    setThresholdInput(String(payload.request.threshold));
    changeTemplate(payload.request.systemPromptTemplate);
    setOrderingInput(payload.request.chunkOrdering);
    setBudgetInput(undefined);
    setEditorRevision((r) => r + 1);
  };
  /** Shows a saved inspection (from history or a file) with the settings it ran with. */
  const showSaved = (saved: InspectionPayload) => {
    load(saved);
    setComparing(false);
    setQuery(saved.query);
    setThresholdInput(String(saved.request.threshold));
    changeTemplate(saved.request.systemPromptTemplate);
    setOrderingInput(saved.request.chunkOrdering);
    setBudgetInput(undefined);
    setEditorRevision((r) => r + 1);
  };
  const restore = (entry: HistoryEntry) => showSaved(entry.payload);
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    const result = await parseInspectionFile(file);
    if (result.ok) {
      setImportError(undefined);
      showSaved(result.payload);
    } else {
      setImportError(`Could not import ${file.name}: ${result.reason}`);
    }
  };
  const clearHistory = () => {
    historyStore.clear();
    setHistory({ entries: [] });
  };
  const rankById = new Map(preview?.accepted.map((c, i) => [c.id, i + 1]));

  const error = state.error ?? loadError;
  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files[0];
        if (!file) return;
        e.preventDefault();
        void importFile(file);
      }}
    >
      {defaults?.research && (
        <section className="research-banner" aria-label="Research mode">
          <p>{RESEARCH_BANNER}</p>
        </section>
      )}
      <header className="app-header">
        <h1>
          <abbr title="Retrieval-augmented generation">RAG</abbr> Pipeline Inspector
        </h1>
        {!comparing && (
          <QueryBar
            adapters={adapters}
            onAdapterSelect={connectOnSelect}
            defaults={defaults}
            running={state.status === "running"}
            query={query}
            onQueryChange={setQuery}
            threshold={thresholdText}
            onThresholdChange={setThresholdInput}
            onRun={runFromBar}
            onCancel={cancel}
          />
        )}
        {defaults?.localOnly && (
          <p className="local-only" role="status" aria-label="Local-only mode">
            Local-only mode: nothing is sent to a public endpoint
          </p>
        )}
        <div className="header-actions">
          <button type="button" aria-pressed={comparing} onClick={() => setComparing((on) => !on)}>
            Compare
          </button>
          <button
            type="button"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            History ({history.entries.length})
          </button>
          <button
            type="button"
            disabled={!payload || state.stream !== undefined}
            onClick={() => setExporting(true)}
          >
            Export
          </button>
          <button type="button" onClick={() => importInput.current?.click()}>
            Import
          </button>
          <button
            type="button"
            aria-expanded={glossaryOpen}
            onClick={() => setGlossaryOpen((open) => !open)}
          >
            Glossary
          </button>
          <input
            ref={importInput}
            type="file"
            accept="application/json,.json"
            aria-label="Import inspection JSON"
            hidden
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      </header>
      <main className="app-main">
        {glossaryOpen && <Glossary />}
        {importError && (
          <div className="import-error" role="alert">
            {importError}{" "}
            <button type="button" onClick={() => setImportError(undefined)}>
              Dismiss
            </button>
          </div>
        )}
        {exporting && payload && (
          <ExportDialog
            query={payload.query}
            remoteIndex={Boolean(payload.metadata.pipeline)}
            onDownload={() => {
              downloadInspection(payload, new Date(), { research: defaults?.research === true });
              setExporting(false);
            }}
            onCancel={() => setExporting(false)}
          />
        )}
        {history.notice && (
          <p className="notice" role="status">
            {history.notice}{" "}
            <button type="button" onClick={() => setHistory((h) => ({ entries: h.entries }))}>
              Dismiss
            </button>
          </p>
        )}
        {historyOpen && (
          <HistoryDrawer entries={history.entries} onRestore={restore} onClear={clearHistory} />
        )}
        {comparing ? (
          <CompareView
            api={api}
            adapters={adapters}
            onAdapterSelect={connectOnSelect}
            defaults={defaults}
            initialQuery={query}
            initialTemplate={template}
            onClose={() => setComparing(false)}
          />
        ) : (
          <>
            {error && <ErrorBanner error={error} />}
            {state.payload && <RunSummary payload={state.payload} />}
            {!payload && state.status !== "running" && (
              <Onboarding
                sampleAvailable={adapters.some((a) => a.id === "sample" && a.status !== "error")}
                onTrySample={trySample}
              />
            )}
            <div className="panels">
              <ChunksPanel
                payload={payload}
                selection={preview}
                threshold={clientThreshold}
                onThresholdChange={(t) => setThresholdInput(String(t))}
                onBudgetChange={setBudgetInput}
                highlightedChunkId={activeChunk}
              />
              <PromptPanel
                payload={payload}
                prompt={preview?.prompt}
                exactCount={{
                  value: exactForPrompt?.value,
                  counting: exactForPrompt?.counting,
                  error: exactForPrompt?.error,
                  disabledReason: payload?.response.skipped
                    ? "This run's chunks are not sent to Claude (the adapter's generation rule), so they cannot be counted by Claude"
                    : defaults && !defaults.generationEnabled
                      ? "Set ANTHROPIC_API_KEY on the server to count tokens exactly"
                      : undefined,
                  onCount: () => void countExactly(),
                }}
                controls={
                  <div className="prompt-controls">
                    <TemplateEditor
                      key={editorRevision}
                      value={template}
                      executed={payload?.request.systemPromptTemplate}
                      defaultTemplate={defaults?.systemPromptTemplate}
                      onChange={changeTemplate}
                    />
                    <div className="ordering-controls">
                      <label>
                        Chunk order
                        <select
                          value={ordering}
                          onChange={(e) => setOrderingInput(e.target.value as ChunkOrdering)}
                        >
                          <option value="score">score (best first)</option>
                          <option value="reverse_score">reverse score (best last)</option>
                          <option value="document">document order</option>
                          {ordering === "pipeline" && (
                            <option value="pipeline">pack order (pipeline)</option>
                          )}
                        </select>
                      </label>
                      {preview && (
                        <OrderingViz
                          chunks={preview.prompt.includedChunkIds.map((id) => ({
                            id,
                            source: preview.accepted.find((c) => c.id === id)?.source ?? id,
                            rank: rankById.get(id) ?? 0,
                          }))}
                        />
                      )}
                    </div>
                  </div>
                }
                driftBanner={
                  payload &&
                  settings &&
                  drift?.drifted && (
                    <DriftBanner
                      descriptions={describeDrift(payload, settings, drift.reasons)}
                      {...(drift.reasons.includes("budget")
                        ? { target: "what the remote pipeline packed" }
                        : {})}
                      running={state.status === "running"}
                      onRerun={rerun}
                      onRevert={revert}
                    />
                  )
                }
              />
              <ResponsePanel
                payload={payload}
                running={state.status === "running"}
                stale={drift?.drifted ?? false}
                onActiveChunk={setActiveChunk}
                llmPass={llmPass}
                onLlmPassChange={setLlmPass}
              />
            </div>
            {research && payload && registry?.payloadId === payload.id && (
              <section className="panel research-report" aria-labelledby="research-report-title">
                <h2 id="research-report-title">Research report</h2>
                {researchReport ? (
                  <>
                    <ResearchReport report={researchReport} />
                    {api.researchBatch && api.researchExport && (
                      <ResearchBatch
                        adapterId={payload.request.adapterId}
                        query={payload.query}
                        settings={{
                          topK: payload.request.topK,
                          model: payload.request.model,
                          maxTokens: payload.request.maxTokens,
                          attribution: payload.request.attribution,
                          ...settings,
                        }}
                        runBatch={api.researchBatch}
                        exportBatch={async (id, format) => {
                          const blob = await api.researchExport!(id, format);
                          downloadBlob(
                            blob,
                            format === "chain-events"
                              ? CHAIN_EVENTS_FILE
                              : `research-batch-${id}.${format}`,
                          );
                        }}
                      />
                    )}
                  </>
                ) : (
                  <p role="alert">Could not read the canary registry: {registry.error}</p>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

interface ExactCountState {
  /** System and user text the count is for. */
  key: string;
  value?: number;
  counting?: boolean;
  error?: string;
}

const TEMPLATE_KEY = "rpi.systemPromptTemplate";

/** Storage may be unavailable (private mode, sandboxed frames): the editor still works. */
function loadTemplate(): string | undefined {
  try {
    return localStorage.getItem(TEMPLATE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function saveTemplate(template: string) {
  try {
    localStorage.setItem(TEMPLATE_KEY, template);
  } catch {
    // Not persisted; the edit still applies to this session.
  }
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
      case "budget":
        return `budget ${settings.budgetTokens} instead of ${request.budgetTokens}`;
      case "template":
        return "system prompt template edited";
      default:
        return `chunk ordering ${settings.chunkOrdering} (ran with ${request.chunkOrdering})`;
    }
  });
}
