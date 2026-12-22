import { useId, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { QUERY_DEFAULTS } from "@rpi/shared";
import type { AdapterSummary, QueryRequest } from "@rpi/shared";
import type { ServerDefaults } from "../api/client";
import { TermHelp } from "./Glossary";

export interface QueryBarProps {
  adapters: AdapterSummary[];
  /** Called when the user picks an adapter, so an unconnected one can be connected. */
  onAdapterSelect?: ((adapterId: string) => void) | undefined;
  defaults: ServerDefaults | undefined;
  running: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  /** Shared with the Panel 1 threshold slider. */
  threshold: string;
  onThresholdChange: (threshold: string) => void;
  onRun: (request: QueryRequest) => void;
  onCancel: () => void;
}

export function QueryBar({
  adapters,
  onAdapterSelect,
  defaults,
  running,
  query,
  onQueryChange,
  threshold,
  onThresholdChange,
  onRun,
  onCancel,
}: QueryBarProps) {
  const helpId = useId();
  // Unset until the user changes them, so server defaults and adapter list apply when they load.
  const [selectedAdapter, setSelectedAdapter] = useState<string>();
  const [topKInput, setTopK] = useState<string>();
  // Empty means the remote pipeline's default; the request then has no budgetTokens.
  const [budgetInput, setBudget] = useState("");

  const adapterId = selectedAdapter ?? adapters.find((a) => a.status !== "error")?.id ?? "";
  const capabilities = adapters.find((a) => a.id === adapterId)?.capabilities;
  const byBudget = capabilities?.selection === "budget";
  const topK = topKInput ?? String(defaults?.topK ?? QUERY_DEFAULTS.topK);

  const canRun = query.trim().length > 0 && adapterId !== "";

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canRun) return;
    if (byBudget) {
      const budgetTokens = budgetInput.trim() === "" ? undefined : Number(budgetInput);
      onRun({
        query: query.trim(),
        adapterId,
        ...(budgetTokens !== undefined ? { budgetTokens } : {}),
      });
      return;
    }
    onRun({ query: query.trim(), adapterId, topK: Number(topK), threshold: Number(threshold) });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter runs (Shift+Enter for a new line); a run while one is in flight replaces it.
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  };

  return (
    <form className="query-bar" onSubmit={submit}>
      <textarea
        aria-label="Query"
        className="query-input"
        placeholder="Paste the query that produced the wrong answer…"
        rows={2}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <label>
        Adapter
        <select
          aria-label="Adapter"
          value={adapterId}
          onChange={(e) => {
            setSelectedAdapter(e.target.value);
            onAdapterSelect?.(e.target.value);
          }}
        >
          {adapters.map((a) => (
            <option
              key={a.id}
              value={a.id}
              disabled={a.status === "error"}
              title={a.error ?? a.status}
            >
              {a.id} ({a.kind})
            </option>
          ))}
        </select>
      </label>
      {byBudget ? (
        <>
          <label>
            Budget (tokens)
            <TermHelp id={`${helpId}-budget-term`} term="Budget" />
            <input
              aria-label="Budget (tokens)"
              aria-describedby={`${helpId}-budget-term ${helpId}-budget`}
              type="number"
              min={capabilities?.budget?.min}
              max={capabilities?.budget?.max}
              step={50}
              placeholder={capabilities?.budget ? String(capabilities.budget.default) : undefined}
              value={budgetInput}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
          <p id={`${helpId}-budget`} className="field-help">
            This pipeline selects chunks by token budget, so Top K and Threshold do not apply: its
            packer fills the budget with chunks in fused rank order.
            {capabilities?.budget &&
              ` ${capabilities.budget.min}–${capabilities.budget.max} tokens; empty uses the pipeline's default of ${capabilities.budget.default} tokens.`}
          </p>
          {capabilities?.queryEmbedding === "remote" && (
            <p className="field-help">Query embedded by the remote pipeline</p>
          )}
        </>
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
              value={topK}
              onChange={(e) => setTopK(e.target.value)}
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
              value={threshold}
              onChange={(e) => onThresholdChange(e.target.value)}
            />
          </label>
        </>
      )}
      <button type="submit" disabled={!canRun || running}>
        Run
      </button>
      {running && (
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      )}
    </form>
  );
}
