import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  QUERY_DEFAULTS,
  diffChunkSets,
  generationProviderOf,
  summariseAttribution,
} from "@rpi/shared";
import type { AdapterSummary, InspectionPayload, QueryRequest, ScoreMetric } from "@rpi/shared";
import type { ApiClient, ServerDefaults } from "../api/client";
import { toRunError } from "../state/inspection";
import type { RunError } from "../state/inspection";
import { TermHelp } from "./Glossary";
import { DecisionHistogram, ScoreHistogram } from "./ScoreHistogram";

type Side = "Left" | "Right";

/**
 * One compare side: adapter, selection (threshold and Top K, or budget) and template. The
 * generation provider joins it in EP-15 (ARCHITECTURE §18.9, §19.5).
 */
interface SideConfig {
  adapterId: string;
  topK: string;
  threshold: string;
  /** Budget-selecting adapters only; empty means the remote default. */
  budget: string;
  template: string;
  /** A generation provider id; empty uses the server's default (§19.5). */
  provider: string;
}

/** The other side's view of a shared chunk. */
interface Pairing {
  matchedBy: "id" | "text" | "overlap";
  otherSide: "left" | "right";
  otherRank: number;
}

const SCALE_NAMES: Record<ScoreMetric, string> = {
  rank_fusion: "relative fused score",
  cosine_similarity: "cosine similarity",
  cosine_distance: "cosine similarity (from cosine distance)",
  l2: "similarity from L2 distance",
  inner_product: "similarity from inner product",
};

const selectsByBudget = (adapters: readonly AdapterSummary[], adapterId: string) =>
  adapters.find((a) => a.id === adapterId)?.capabilities?.selection === "budget";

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
  providers,
  defaultProvider,
  onChange,
  onAdapterSelect,
}: {
  side: Side;
  config: SideConfig;
  adapters: AdapterSummary[];
  providers: readonly string[];
  defaultProvider: string | undefined;
  onChange: (config: SideConfig) => void;
  onAdapterSelect?: ((adapterId: string) => void) | undefined;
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
          onChange={(e) => {
            set({ adapterId: e.target.value });
            onAdapterSelect?.(e.target.value);
          }}
        >
          {adapters.map((a) => (
            <option key={a.id} value={a.id}>
              {a.id} ({a.kind}){a.status === "error" ? " — unavailable" : ""}
            </option>
          ))}
        </select>
      </label>
      {selectsByBudget(adapters, config.adapterId) ? (
        <label>
          Budget (tokens)
          <input
            aria-label="Budget (tokens)"
            aria-describedby={`${helpId}-budget`}
            type="number"
            step={50}
            placeholder={String(
              adapters.find((a) => a.id === config.adapterId)?.capabilities?.budget?.default ?? "",
            )}
            value={config.budget}
            onChange={(e) => set({ budget: e.target.value })}
          />
          <span id={`${helpId}-budget`} className="field-help">
            This pipeline selects by token budget; empty uses its default.
          </span>
        </label>
      ) : (
        <>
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
        </>
      )}
      <label className="compare-provider">
        Generation provider
        <input
          aria-label="Generation provider"
          aria-describedby={`${helpId}-provider ${helpId}-provider-term`}
          list={`${helpId}-providers`}
          spellCheck={false}
          autoComplete="off"
          value={config.provider}
          placeholder={defaultProvider}
          onChange={(e) => set({ provider: e.target.value })}
        />
        <datalist id={`${helpId}-providers`}>
          {providers.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <TermHelp id={`${helpId}-provider-term`} term="Generation provider" />
        <span id={`${helpId}-provider`} className="field-help">
          A provider id such as claude:claude-sonnet-5-5 or openai-chat:‹model›; empty uses the
          server's default.
        </span>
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
  pairings,
  ranksOnly,
}: {
  side: Side;
  result: SideResult;
  /** Accepted chunks not on the other side, once both sides have results. */
  onlyIds: Set<string> | undefined;
  /** Shared chunks of this side, by id. */
  pairings: Map<string, Pairing> | undefined;
  /** Either side is a rank fusion: show ranks and no scores. */
  ranksOnly: boolean;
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
      {result.status === "success" && (
        <SuccessView
          payload={result.payload}
          onlyIds={onlyIds}
          pairings={pairings}
          ranksOnly={ranksOnly}
        />
      )}
    </section>
  );
}

function pairingText(pairing: Pairing) {
  const kind = pairing.matchedBy === "overlap" ? "overlaps" : "in both";
  return `${kind} · ${pairing.otherSide} #${pairing.otherRank}`;
}

function SuccessView({
  payload,
  onlyIds,
  pairings,
  ranksOnly,
}: {
  payload: InspectionPayload;
  onlyIds: Set<string> | undefined;
  pairings: Map<string, Pairing> | undefined;
  ranksOnly: boolean;
}) {
  const chunks = accepted(payload);
  const { response } = payload;
  const { pipeline } = payload.metadata;
  const summary = response.attribution.length > 0 && summariseAttribution(response.attribution);
  return (
    <>
      {pipeline ? (
        <p className="compare-summary">
          {payload.request.adapterId} · budget {payload.request.budgetTokens} · {chunks.length}{" "}
          packed · {pipeline.budget.used} / {payload.request.budgetTokens} tokens
        </p>
      ) : (
        <p className="compare-summary">
          {payload.request.adapterId} · top {payload.request.topK} · threshold{" "}
          {payload.request.threshold.toFixed(2)} · {chunks.length} accepted
        </p>
      )}
      {pipeline ? (
        <DecisionHistogram
          decisions={payload.retrievedChunks.map((chunk) => ({
            score: chunk.score,
            packed: !chunk.rejected,
          }))}
        />
      ) : (
        <ScoreHistogram
          histogram={payload.metadata.scoreHistogram}
          threshold={payload.request.threshold}
        />
      )}
      {chunks.length === 0 ? (
        <p className="empty">No chunks passed the threshold.</p>
      ) : (
        <ol className="compare-chunks" aria-label="Accepted chunks">
          {chunks.map((chunk) => {
            const only = onlyIds?.has(chunk.id);
            const pairing = pairings?.get(chunk.id);
            // Ranks across scales: the other side's rank, never a score difference (§18.9).
            const badge = only
              ? "only here"
              : ranksOnly && pairing
                ? pairingText(pairing)
                : pairing?.matchedBy === "overlap"
                  ? "overlaps"
                  : "in both";
            return (
              <li
                key={chunk.id}
                aria-label={`Chunk ${chunk.source}${onlyIds ? `, ${badge}` : ""}`}
                data-chunk-id={chunk.id}
                data-only={only ? "true" : undefined}
              >
                <span className="compare-rank">#{chunk.rank}</span>
                <span className="compare-source">{chunk.source}</span>
                {!ranksOnly && <span className="compare-score">{chunk.score.toFixed(2)}</span>}
                {onlyIds && <span className="compare-badge">{badge}</span>}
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
      <p className="compare-provider">Generated by {generationProviderOf(payload)}</p>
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
  onAdapterSelect,
  defaults,
  initialQuery,
  initialTemplate,
  onClose,
}: {
  api: ApiClient;
  adapters: AdapterSummary[];
  /** Called when a side picks an adapter, so an unconnected one can be connected. */
  onAdapterSelect?: ((adapterId: string) => void) | undefined;
  defaults: ServerDefaults | undefined;
  initialQuery: string;
  initialTemplate: string;
  onClose: () => void;
}) {
  const initial = (): SideConfig => ({
    adapterId: adapters.find((a) => a.status !== "error")?.id ?? adapters[0]?.id ?? "",
    topK: String(defaults?.topK ?? QUERY_DEFAULTS.topK),
    threshold: String(defaults?.threshold ?? QUERY_DEFAULTS.threshold),
    budget: "",
    template: initialTemplate,
    provider: "",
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
      const budgetTokens = config.budget.trim() === "" ? undefined : Number(config.budget);
      const provider = config.provider.trim();
      const base: QueryRequest = selectsByBudget(adapters, config.adapterId)
        ? {
            query: query.trim(),
            adapterId: config.adapterId,
            ...(budgetTokens !== undefined ? { budgetTokens } : {}),
            systemPromptTemplate: config.template,
          }
        : {
            query: query.trim(),
            adapterId: config.adapterId,
            topK: Number(config.topK),
            threshold: Number(config.threshold),
            systemPromptTemplate: config.template,
          };
      const request: QueryRequest = provider ? { ...base, model: provider } : base;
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
  const both =
    left.status === "success" && right.status === "success"
      ? { left: left.payload, right: right.payload }
      : undefined;
  const ranksOnly =
    both !== undefined &&
    [both.left, both.right].some((p) => p.metadata.nativeMetric === "rank_fusion");
  const leftPairings =
    diff &&
    new Map(
      diff.shared.map((s): [string, Pairing] => [
        s.left.id,
        { matchedBy: s.matchedBy, otherSide: "right", otherRank: s.right.rank },
      ]),
    );
  const rightPairings =
    diff &&
    new Map(
      diff.shared.map((s): [string, Pairing] => [
        s.right.id,
        { matchedBy: s.matchedBy, otherSide: "left", otherRank: s.left.rank },
      ]),
    );
  const leftIndex = both?.left.metadata.pipeline?.indexVersion;
  const rightIndex = both?.right.metadata.pipeline?.indexVersion;
  // Two providers: each side is an ordinary run; the pair compares generators only when the
  // server built the same prompt from the same index (§19.5, D-37).
  const generatorNote = (() => {
    if (!both) return undefined;
    if (generationProviderOf(both.left) === generationProviderOf(both.right)) return undefined;
    if (leftIndex !== rightIndex) return undefined;
    return both.left.prompt.fullPrompt === both.right.prompt.fullPrompt
      ? "Same prompt on both sides — only the generator differs"
      : "The two prompts differ, so this is not a comparison of the generators alone.";
  })();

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
              providers={defaults?.providers ?? []}
              defaultProvider={defaults?.model}
              onAdapterSelect={onAdapterSelect}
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
      {both && ranksOnly && (
        <p className="compare-note">
          Left: {SCALE_NAMES[both.left.metadata.nativeMetric]}. Right:{" "}
          {SCALE_NAMES[both.right.metadata.nativeMetric]}. Compare ranks, not numbers.
        </p>
      )}
      {generatorNote && <p className="compare-note">{generatorNote}</p>}
      {leftIndex && rightIndex && leftIndex !== rightIndex && (
        <p className="compare-note">
          The two runs used different index versions (left {leftIndex}, right {rightIndex}), so
          their candidates may differ.
        </p>
      )}
      <div className="compare-results">
        <SideResultView
          side="Left"
          result={left}
          onlyIds={diff && new Set(diff.leftOnly.map((c) => c.id))}
          pairings={leftPairings}
          ranksOnly={ranksOnly}
        />
        <SideResultView
          side="Right"
          result={right}
          onlyIds={diff && new Set(diff.rightOnly.map((c) => c.id))}
          pairings={rightPairings}
          ranksOnly={ranksOnly}
        />
      </div>
    </section>
  );
}
