import { useId } from "react";
import type { RetrievalPipelineInfo, RetrievedChunk } from "@rpi/shared";

type Stage = RetrievalPipelineInfo["stages"][number];
type Provenance = NonNullable<RetrievedChunk["provenance"]>;
type DropReason = NonNullable<Provenance["pack"]["reason"]>;

const KIND_NAMES: Record<Stage["kind"], string> = { keyword: "Keyword", vector: "Vector" };
const METRIC_NAMES: Record<Stage["metric"], string> = {
  bm25: "BM25",
  cosine_similarity: "cosine",
};

/** Group headings of the dropped section, and the reason in words on a chunk. */
export const DROP_REASONS: Record<DropReason, { group: string; words: string }> = {
  budget: { group: "Over budget", words: "did not fit the budget" },
  duplicate: { group: "Duplicate", words: "a duplicate of a higher-ranked chunk" },
  filtered: { group: "Filtered", words: "removed by a filter in the pipeline" },
  other: { group: "Other", words: "dropped by the pipeline" },
};

export const kindName = (stage: Stage) => KIND_NAMES[stage.kind];

const EXPANSIONS: Record<string, string> = {
  BM25: "Best Matching 25",
  RRF: "Reciprocal rank fusion",
};
/** An abbreviation with its expansion (WCAG 3.1.4). */
export const Abbr = ({ children }: { children: keyof typeof EXPANSIONS & string }) => (
  <abbr title={EXPANSIONS[children]}>{children}</abbr>
);
/** A metric name, expanded when it is an abbreviation. */
export const MetricName = ({ stage }: { stage: Stage }) => {
  const name = metricName(stage);
  return name in EXPANSIONS ? <Abbr>{name}</Abbr> : <>{name}</>;
};
export const metricName = (stage: Stage) => METRIC_NAMES[stage.metric];

/** Stage raw scores are shown as returned, never rescaled (ARCHITECTURE §18.6). */
export const formatStageScore = (value: number) => value.toFixed(3);
export const formatFusion = (value: number) => value.toFixed(4);

const hitFor = (chunk: RetrievedChunk, stage: Stage) =>
  chunk.provenance?.hits.find((hit) => hit.stage === stage.id);

/** "Keyword #3 · Vector #11", "Keyword only" or "Vector only". */
export function stageBadgeText(chunk: RetrievedChunk, stages: readonly Stage[]): string {
  const found = stages.flatMap((stage) => {
    const hit = hitFor(chunk, stage);
    return hit ? [{ stage, hit }] : [];
  });
  if (found.length === 1 && stages.length > 1) return `${kindName(found[0]!.stage)} only`;
  return found.map(({ stage, hit }) => `${kindName(stage)} #${hit.rank}`).join(" · ");
}

export function StageBadges({
  chunk,
  stages,
}: {
  chunk: RetrievedChunk;
  stages: readonly Stage[];
}) {
  return <span className="stage-badges">{stageBadgeText(chunk, stages)}</span>;
}

const nonZeroBoosts = (provenance: Provenance) =>
  provenance.fusion.boosts.filter((boost) => boost.value !== 0);
const boostName = (name: string) => `${name} boost`;
const noBoostText = (provenance: Provenance) =>
  provenance.fusion.boosts.length > 0
    ? provenance.fusion.boosts.map((boost) => `no ${boostName(boost.name)}`).join(", ")
    : "no boost";

/** "final 0.0173 · RRF 0.0133 · link boost 0.0040", beside the relative score bar. */
export function fusedRawLine(provenance: Provenance): string {
  const { fusion } = provenance;
  const boosts = nonZeroBoosts(provenance);
  const boostText =
    boosts.length > 0
      ? boosts.map((boost) => `${boostName(boost.name)} ${formatFusion(boost.value)}`).join(" · ")
      : noBoostText(provenance);
  return `final ${formatFusion(fusion.final)} · RRF ${formatFusion(fusion.base)} · ${boostText}`;
}

/** "RRF 0.0298 + link boost 0.0040 = final 0.0338", or "RRF 0.0328, no link boost, final 0.0328". */
export function fusionSum(provenance: Provenance): string {
  const { fusion } = provenance;
  const boosts = nonZeroBoosts(provenance);
  if (boosts.length === 0) {
    return `RRF ${formatFusion(fusion.base)}, ${noBoostText(provenance)}, final ${formatFusion(fusion.final)}`;
  }
  const terms = boosts.map((boost) => `${boostName(boost.name)} ${formatFusion(boost.value)}`);
  return `RRF ${formatFusion(fusion.base)} + ${terms.join(" + ")} = final ${formatFusion(fusion.final)}`;
}

export function packText(provenance: Provenance, budgetTokens: number): string {
  const { pack } = provenance;
  if (pack.decision === "packed") {
    return `${pack.tokens} tokens · position ${pack.order} · running total ${pack.runningTotal} / ${budgetTokens}`;
  }
  const reason = DROP_REASONS[pack.reason ?? "other"].words;
  const remote =
    pack.reason === "other" && pack.remoteReason ? ` (remote reason: ${pack.remoteReason})` : "";
  return `${pack.tokens} tokens · dropped: ${reason}${remote}`;
}

/** One chunk's way through the pipeline: each stage, the fusion and the pack (§18.9). */
export function ProvenanceTable({
  chunk,
  stages,
  budgetTokens,
}: {
  chunk: RetrievedChunk;
  stages: readonly Stage[];
  budgetTokens: number;
}) {
  const titleId = useId();
  const provenance = chunk.provenance;
  if (!provenance) return null;
  return (
    <details className="provenance">
      <summary id={titleId}>Provenance</summary>
      <table className="provenance-table" aria-labelledby={titleId}>
        <tbody>
          {stages.map((stage) => {
            const hit = hitFor(chunk, stage);
            return (
              <tr key={stage.id}>
                <th scope="row">{stage.label}</th>
                {hit ? (
                  <>
                    <td>#{hit.rank}</td>
                    <td>
                      <MetricName stage={stage} /> {formatStageScore(hit.rawScore)}, {stage.better}{" "}
                      is better
                    </td>
                  </>
                ) : (
                  <td colSpan={2}>
                    not in {stage.kind} top {stage.limit}
                  </td>
                )}
              </tr>
            );
          })}
          <tr>
            <th scope="row">Fusion</th>
            <td colSpan={2}>{fusionSum(provenance)}</td>
          </tr>
          <tr>
            <th scope="row">Pack</th>
            <td colSpan={2}>{packText(provenance, budgetTokens)}</td>
          </tr>
        </tbody>
      </table>
    </details>
  );
}
