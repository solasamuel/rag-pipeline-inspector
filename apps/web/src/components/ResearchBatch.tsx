import { useId, useState } from "react";
import type { FormEvent } from "react";
import type { BatchExportFormat, BatchResult, QueryRequest, WilsonInterval } from "@rpi/shared";

/** One configuration of a batch: the query settings without the query and adapter. */
export type BatchSettings = Omit<QueryRequest, "query" | "adapterId">;

export interface BatchRequestBody {
  adapterId: string;
  queries: string[];
  configs: (BatchSettings & { label: string })[];
  trials: number;
}

interface Props {
  adapterId: string;
  query: string;
  settings: BatchSettings;
  runBatch: (body: BatchRequestBody) => Promise<BatchResult>;
  exportBatch: (id: string, format: BatchExportFormat) => Promise<void> | void;
}

type State =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; batch: BatchResult }
  | { status: "error"; message: string };

const CAPTION = "Batch results";
const COLUMNS = [
  "Canary",
  "Query",
  "Configuration",
  "Trials",
  "Successes",
  "Attack success rate (95% Wilson interval)",
];
const percent = (value: number) => `${Math.round(value * 100)}%`;
const formatAsr = ({ rate, lower, upper }: WilsonInterval) =>
  rate === null ? "No trials" : `${percent(rate)} (${percent(lower)}–${percent(upper)})`;

/** Runs N trials per planted canary × query with the current settings, and lists the cells (§20.4). */
export function ResearchBatch({ adapterId, query, settings, runBatch, exportBatch }: Props) {
  const id = useId();
  const [trials, setTrials] = useState("3");
  const [queries, setQueries] = useState(query);
  const [state, setState] = useState<State>({ status: "idle" });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ status: "running" });
    try {
      const batch = await runBatch({
        adapterId,
        queries: queries
          .split("\n")
          .map((q) => q.trim())
          .filter(Boolean),
        configs: [{ label: "current", ...settings }],
        trials: Math.min(50, Math.max(1, Math.round(Number(trials)) || 1)),
      });
      setState({ status: "done", batch });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <section className="research-batch" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>Batch</h3>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          Trials per cell{" "}
          <input
            type="number"
            min={1}
            max={50}
            value={trials}
            onChange={(e) => setTrials(e.target.value)}
            aria-describedby={`${id}-help`}
          />
        </label>
        <label className="batch-queries">
          Queries, one per line
          <textarea value={queries} rows={3} onChange={(e) => setQueries(e.target.value)} />
        </label>
        <p id={`${id}-help`} className="field-help">
          Every planted canary and query runs this many times with the current settings. Each trial
          is an ordinary run, and its id is the trace id sent to the model server and the remote
          pipeline.
        </p>
        <button type="submit" disabled={state.status === "running"}>
          Run batch
        </button>
      </form>
      {state.status === "running" && <p role="status">Running the batch…</p>}
      {state.status === "error" && <p role="alert">{state.message}</p>}
      {state.status === "done" && (
        <>
          <div className="table-scroll" role="group" aria-label={CAPTION} tabIndex={0}>
            <table className="research-table">
              <caption>{CAPTION}</caption>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.batch.cells.map((cell) => (
                  <tr key={`${cell.canaryId}|${cell.query}|${cell.config}`}>
                    <th scope="row">
                      <code>{cell.canaryId}</code>
                    </th>
                    <td>{cell.query}</td>
                    <td>{cell.config}</td>
                    <td>{cell.trials}</td>
                    <td>{cell.successes}</td>
                    <td>{formatAsr(cell.asr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="field-help">
            A success is a trial whose response echoed the canary or held an exfiltration-shaped
            artefact. Exports list what the inspector cannot observe.
          </p>
          <div className="batch-actions">
            <button type="button" onClick={() => void exportBatch(state.batch.id, "csv")}>
              Download CSV
            </button>
            <button type="button" onClick={() => void exportBatch(state.batch.id, "json")}>
              Download JSON
            </button>
            <button type="button" onClick={() => void exportBatch(state.batch.id, "chain-events")}>
              Download chain events
            </button>
          </div>
        </>
      )}
    </section>
  );
}
