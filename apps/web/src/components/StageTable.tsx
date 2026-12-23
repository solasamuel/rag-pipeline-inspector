import { useId, useState } from "react";
import type { ReactNode } from "react";
import type { RetrievalPipelineInfo, RetrievedChunk } from "@rpi/shared";
import {
  Abbr,
  DROP_REASONS,
  formatFusion,
  formatStageScore,
  kindName,
  MetricName,
  metricName,
} from "./Provenance";

type Stage = RetrievalPipelineInfo["stages"][number];
type Direction = "ascending" | "descending";

interface Column {
  key: string;
  /** Text of the header: its accessible name and the stacked layout's value label. */
  header: string;
  /** Rendered header, when it differs from the text (an expanded abbreviation). */
  headerNode?: ReactNode;
  /** Sort key; undefined sorts last in both directions. */
  value: (chunk: RetrievedChunk) => number | string | undefined;
  cell: (chunk: RetrievedChunk) => ReactNode;
}

/** A dash to the eye; to assistive technology, which list the chunk was not in. */
const absent = (stage: Stage) => (
  <>
    <span aria-hidden="true">—</span>
    <span className="visually-hidden">
      not in {stage.kind} top {stage.limit}
    </span>
  </>
);

const prov = (chunk: RetrievedChunk) => chunk.provenance!;
const boostSum = (chunk: RetrievedChunk) =>
  prov(chunk).fusion.boosts.reduce((sum, boost) => sum + boost.value, 0);

function decisionText(chunk: RetrievedChunk) {
  const { pack } = prov(chunk);
  return pack.decision === "packed"
    ? `packed #${pack.order}`
    : `dropped: ${DROP_REASONS[pack.reason ?? "other"].group.toLowerCase()}`;
}

function columnsFor(stages: readonly Stage[]): Column[] {
  const stageColumns = stages.flatMap((stage): Column[] => {
    const hit = (chunk: RetrievedChunk) => prov(chunk).hits.find((h) => h.stage === stage.id);
    return [
      {
        key: `${stage.id}-rank`,
        header: `${kindName(stage)} rank`,
        value: (chunk) => hit(chunk)?.rank,
        cell: (chunk) => {
          const rank = hit(chunk)?.rank;
          return rank === undefined ? absent(stage) : `#${rank}`;
        },
      },
      {
        key: `${stage.id}-score`,
        header: metricName(stage) === "cosine" ? "Cosine" : metricName(stage),
        headerNode: metricName(stage) === "cosine" ? "Cosine" : <MetricName stage={stage} />,
        value: (chunk) => hit(chunk)?.rawScore,
        cell: (chunk) => {
          const score = hit(chunk)?.rawScore;
          return score === undefined ? absent(stage) : formatStageScore(score);
        },
      },
    ];
  });
  return [
    {
      key: "chunk",
      header: "Chunk",
      value: (chunk) => chunk.source,
      cell: (chunk) => (
        <>
          {chunk.source}
          <span className="chunk-id">{chunk.id}</span>
        </>
      ),
    },
    ...stageColumns,
    {
      key: "rrf",
      header: "RRF",
      headerNode: <Abbr>RRF</Abbr>,
      value: (chunk) => prov(chunk).fusion.base,
      cell: (chunk) => formatFusion(prov(chunk).fusion.base),
    },
    {
      key: "boost",
      header: "Boost",
      value: boostSum,
      cell: (chunk) => formatFusion(boostSum(chunk)),
    },
    {
      key: "final",
      header: "Final",
      value: (chunk) => prov(chunk).fusion.final,
      cell: (chunk) => formatFusion(prov(chunk).fusion.final),
    },
    {
      key: "fused-rank",
      header: "Fused rank",
      value: (chunk) => chunk.rank,
      cell: (chunk) => `#${chunk.rank}`,
    },
    {
      key: "tokens",
      header: "Tokens",
      value: (chunk) => prov(chunk).pack.tokens,
      cell: (chunk) => String(prov(chunk).pack.tokens),
    },
    {
      key: "decision",
      header: "Decision",
      value: decisionText,
      cell: decisionText,
    },
  ];
}

/** Sorted copy: absent values last in both directions, ties in fused rank order. */
function sortRows(rows: readonly RetrievedChunk[], column: Column, direction: Direction) {
  const sign = direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = column.value(a);
    const y = column.value(b);
    if (x === undefined || y === undefined) {
      if (x !== y) return x === undefined ? 1 : -1;
    } else if (x !== y) {
      const order =
        typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return sign * order;
    }
    return a.rank - b.rank;
  });
}

/** Summary: "20 keyword · 20 vector · 31 fused (9 in both) · 4 packed · 561 / 600 tokens". */
export function stageSummary(
  candidates: readonly RetrievedChunk[],
  stages: readonly (Stage & { returned: number })[],
  tokensUsed: number,
  budgetTokens: number,
) {
  const inEvery = candidates.filter((chunk) =>
    stages.every((stage) => prov(chunk).hits.some((hit) => hit.stage === stage.id)),
  ).length;
  const packed = candidates.filter((chunk) => prov(chunk).pack.decision === "packed").length;
  const lists = stages.map((stage) => `${stage.returned} ${stage.kind}`).join(" · ");
  const both = stages.length === 2 ? "in both" : "in every list";
  // With one list in use, every candidate is in it: no overlap to count.
  const overlap = stages.length > 1 ? ` (${inEvery} ${both})` : "";
  return `${lists} · ${candidates.length} fused${overlap} · ${packed} packed · ${tokensUsed} / ${budgetTokens} tokens`;
}

/** Every fused candidate against every stage (ARCHITECTURE §18.9). Collapsed by default. */
export function StageTable({
  candidates,
  stages,
  tokensUsed,
  budgetTokens,
}: {
  candidates: readonly RetrievedChunk[];
  stages: readonly (Stage & { returned: number })[];
  tokensUsed: number;
  budgetTokens: number;
}) {
  const captionId = useId();
  const columns = columnsFor(stages);
  const [sort, setSort] = useState<{ key: string; direction: Direction }>({
    key: "fused-rank",
    direction: "ascending",
  });
  const active = columns.find((column) => column.key === sort.key) ?? columns[0]!;
  const byFused = [...candidates].sort((a, b) => a.rank - b.rank);
  const rows = sortRows(byFused, active, sort.direction);
  const toggle = (key: string) =>
    setSort((current) => ({
      key,
      direction:
        current.key === key && current.direction === "ascending" ? "descending" : "ascending",
    }));
  return (
    <details className="stage-table">
      <summary>Stage table ({candidates.length} candidates)</summary>
      <p className="stage-summary">{stageSummary(candidates, stages, tokensUsed, budgetTokens)}</p>
      <div className="stage-table-scroll">
        <table aria-labelledby={captionId}>
          <caption id={captionId}>Every candidate by stage</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={column.key === sort.key ? sort.direction : "none"}
                >
                  <button type="button" className="sort-button" onClick={() => toggle(column.key)}>
                    {column.headerNode ?? column.header}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((chunk) => (
              <tr key={chunk.id} data-chunk-id={chunk.id}>
                {columns.map((column, i) =>
                  i === 0 ? (
                    <th key={column.key} scope="row">
                      {column.cell(chunk)}
                    </th>
                  ) : (
                    <td key={column.key} data-label={column.header}>
                      {column.cell(chunk)}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
