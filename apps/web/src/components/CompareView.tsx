import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { QUERY_DEFAULTS, diffChunkSets, summariseAttribution } from "@rpi/shared";
import type { AdapterSummary, InspectionPayload, QueryRequest } from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "../api/client";
import { toRunError } from "../state/inspection";
import type { RunError } from "../state/inspection";
import { TermHelp } from "./Glossary";
import { ScoreHistogram } from "./ScoreHistogram";

type Side = "Left" | "Right";

interface SideConfig {
  adapterId: string;
  topK: string;
  threshold: string;
  template: string;
}

type SideResult =
  | { status: "idle" }
  | { status: "running" }
  | { status: "success"; payload: InspectionPayload }
  | { status: "error"; error: RunError };

const accepted = (payload: InspectionPayload) => payload.retrievedChunks.filter((c) => !c.rejected);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function ConfigFields({
  side,
  config,
  adapters,
  onChange,
}: {
  side: Side;
  config: SideConfig;
  adapters: AdapterSummary[];
  onChange: (config: SideConfig) => void;
}) {
  const set = (patch: Partial<SideConfig>) => onChange({ ...config, ...patch });
  const helpId = useId();
  return (
    <fieldset className="compare-config">
      <legend>{side}</legend>
      <label>
        Adapter
        <select
          aria-label="Adapter"
          value={config.adapterId}
          onChange={(e) => set({ adapterId: e.target.value })}
        >
          {adapters.map((a) => (
            <option key={a.id} value={a.id}>
              {a.id} ({a.kind}){a.status === "error" ? " — unavailable" : ""}
            </option>
          ))}
        </select>
      </label>
      <label>
        Top K
        <TermHelp id={`${helpId}-topk`} term="Top K" />
        <input
          aria-label="Top K"
          aria-describedby={`${helpId}-topk`}
          type="number"
          min={1}
          max={50}
          value={config.topK}
          onChange={(e) => set({ topK: e.target.value })}
        />
      </label>
      <label>
        Threshold
        <TermHelp id={`${helpId}-threshold`} term="Threshold" />
        <input
          aria-label="Threshold"
          aria-describedby={`${helpId}-threshold`}
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={config.threshold}
          onChange={(e) => set({ threshold: e.target.value })}
        />
      </label>
      <label className="compare-template">
        System prompt template
        <textarea
          rows={3}
          spellCheck={false}
          value={config.template}
          onChange={(e) => set({ template: e.target.value })}
        />
      </label>
    </fieldset>
  );
}

function SideResultView({
  side,
  result,
  onlyIds,
}: {
  side: Side;
  result: SideResult;
  /** Accepted chunks not on the other side, once both sides have results. */
  onlyIds: Set<string> | undefined;
}) {
  return (
    <section
      className="compare-result"
      aria-label={`${side} result`}
      aria-busy={result.status === "running"}
    >
      <h3>{side}</h3>
      {result.status === "idle" && <p className="empty">Run both sides to compare.</p>}
      {result.status === "running" && <p className="empty">Running…</p>}
      {result.status === "error" && (
        <div className="stage-error" role="alert">
          <strong>{result.error.code}</strong> {result.error.message}
          {result.error.hint && <p className="hint">{result.error.hint}</p>}
        </div>
      )}
      {result.status === "success" && <SuccessView payload={result.payload} onlyIds={onlyIds} />}
    </section>
  );
}

function SuccessView({
  payload,
  onlyIds,
}: {
  payload: InspectionPayload;
  onlyIds: Set<string> | undefined;
}) {
  const chunks = accepted(payload);
  const { response } = payload;
  const summary = response.attribution.length > 0 && summariseAttribution(response.attribution);
  return (
    <>
      <p className="compare-summary">
        {payload.request.adapterId} · top {payload.request.topK} · threshold{" "}
        {payload.request.threshold.toFixed(2)} · {chunks.length} accepted
      </p>
      <ScoreHistogram
        histogram={payload.metadata.scoreHistogram}
        threshold={payload.request.threshold}
      />
      {chunks.length === 0 ? (
        <p className="empty">No chunks passed the threshold.</p>
      ) : (
        <ol className="compare-chunks" aria-label="Accepted chunks">
          {chunks.map((chunk) => {
            const only = onlyIds?.has(chunk.id);
            return (
              <li
                key={chunk.id}
                aria-label={`Chunk ${chunk.source}${only ? ", only here" : onlyIds ? ", in both" : ""}`}
                data-only={only ? "true" : undefined}
              >
                <span className="compare-rank">#{chunk.rank}</span>
                <span className="compare-source">{chunk.source}</span>
                <span className="compare-score">{chunk.score.toFixed(2)}</span>
                {onlyIds && <span className="compare-badge">{only ? "only here" : "in both"}</span>}
              </li>
            );
          })}
        </ol>
      )}
      {response.error && (
        <div className="stage-error" role="alert">
          <strong>{response.error.code}</strong> {response.error.message}
        </div>
      )}
      <p className="compare-response" data-testid="compare-response">
        {response.text || "No response text."}
      </p>
      {summary && (
        <p className="compare-attribution">
          {summary.attributed}/{response.attribution.length} sentences attributed ·{" "}
          {summary.modelKnowledge} from model knowledge
        </p>
      )}
    </>
  );
}

/** Two configurations of the same query, run in parallel and diffed (FT-10.02). */
export function CompareView({
  api,
  adapters,
  defaults,
  initialQuery,
  initialTemplate,
  onClose,
}: {
  api: ApiClient;
  adapters: AdapterSummary[];
  defaults: ServerDefaults | undefined;
  initialQuery: string;
  initialTemplate: string;
  onClose: () => void;
}) {
  const initial = (): SideConfig => ({
    adapterId: adapters.find((a) => a.status !== "error")?.id ?? adapters[0]?.id ?? "",
    topK: String(defaults?.topK ?? QUERY_DEFAULTS.topK),
    threshold: String(defaults?.threshold ?? QUERY_DEFAULTS.threshold),
    template: initialTemplate,
  });
  const [query, setQuery] = useState(initialQuery);
  const [configs, setConfigs] = useState<Record<Side, SideConfig>>(() => ({
    Left: initial(),
    Right: initial(),
  }));
  const [results, setResults] = useState<Record<Side, SideResult>>({
    Left: { status: "idle" },
    Right: { status: "idle" },
  });
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);

  const runBoth = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setResults({ Left: { status: "running" }, Right: { status: "running" } });
    for (const side of ["Left", "Right"] as const) {
      const config = configs[side];
      const request: QueryRequest = {
        query: query.trim(),
        adapterId: config.adapterId,
        topK: Number(config.topK),
        threshold: Number(config.threshold),
        systemPromptTemplate: config.template,
      };
      api.query(request, current.signal).then(
        (payload) => {
          if (!current.signal.aborted)
            setResults((r) => ({ ...r, [side]: { status: "success", payload } }));
        },
        (error: unknown) => {
          if (!current.signal.aborted)
            setResults((r) => ({ ...r, [side]: { status: "error", error: toRunError(error) } }));
        },
      );
    }
  };

  const { Left: left, Right: right } = results;
  const diff =
    left.status === "success" && right.status === "success"
      ? diffChunkSets(accepted(left.payload), accepted(right.payload))
      : undefined;
  const running = left.status === "running" || right.status === "running";

  return (
    <section className="compare" aria-label="Compare">
      <form className="compare-form" onSubmit={runBoth}>
        <div className="compare-header">
          <h2>Compare</h2>
          <button type="button" onClick={onClose}>
            Close compare
          </button>
        </div>
        <textarea
          aria-label="Compare query"
          className="compare-query"
          rows={2}
          placeholder="Ask the same question of both configurations"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="compare-configs">
          {(["Left", "Right"] as const).map((side) => (
            <ConfigFields
              key={side}
              side={side}
              config={configs[side]}
              adapters={adapters}
              onChange={(config) => setConfigs((c) => ({ ...c, [side]: config }))}
            />
          ))}
        </div>
        <button type="submit" disabled={!query.trim() || running}>
          Run both
        </button>
      </form>
      {diff && (
        <p className="compare-overlap" role="status" aria-label="Overlap">
          {plural(diff.shared.length, "chunk")} in both · {diff.leftOnly.length} only left ·{" "}
          {diff.rightOnly.length} only right
        </p>
      )}
      <div className="compare-results">
        <SideResultView
          side="Left"
          result={left}
          onlyIds={diff && new Set(diff.leftOnly.map((c) => c.id))}
        />
        <SideResultView
          side="Right"
          result={right}
          onlyIds={diff && new Set(diff.rightOnly.map((c) => c.id))}
        />
      </div>
    </section>
  );
}
