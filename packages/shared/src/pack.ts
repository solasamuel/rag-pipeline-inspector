import type { PackRule, RetrievedChunk } from "./types";

const byRank = (a: RetrievedChunk, b: RetrievedChunk) => a.rank - b.rank;

/**
 * Re-packs the candidates of a pipeline run to a token budget, following the rule the remote
 * pipeline declares (ARCHITECTURE §18.8). Pure: used by the budget slider, the conformance check
 * and the reference pipeline in tests.
 *
 * Candidates are walked in fused rank order. A chunk is packed when the running total plus its
 * tokens plus the per-chunk overhead fits; otherwise it is dropped with reason "budget", and
 * `greedy_stop` drops everything after it. Token counts are the remote side's and are never
 * re-counted. A chunk the remote side dropped for another reason stays dropped at every budget.
 * Every candidate is returned once, in the order given; score and rank are untouched.
 */
export function packToBudget(
  candidates: readonly RetrievedChunk[],
  budgetTokens: number,
  rule: PackRule,
): RetrievedChunk[] {
  const decided = new Map<string, RetrievedChunk>();
  let runningTotal = 0;
  let order = 0;
  let stopped = false;
  for (const chunk of [...candidates].sort(byRank)) {
    const { provenance } = chunk;
    if (!provenance) {
      throw new Error(
        `Chunk "${chunk.id}" has no provenance; only pipeline candidates can be packed`,
      );
    }
    const { pack } = provenance;
    if (pack.decision === "dropped" && pack.reason !== "budget") {
      decided.set(chunk.id, chunk);
      continue;
    }
    const cost = pack.tokens + rule.overheadTokens;
    if (!stopped && runningTotal + cost <= budgetTokens) {
      runningTotal += cost;
      order += 1;
      decided.set(chunk.id, {
        ...chunk,
        rejected: false,
        provenance: {
          ...provenance,
          pack: { decision: "packed", tokens: pack.tokens, order, runningTotal },
        },
      });
      continue;
    }
    if (rule.strategy === "greedy_stop") stopped = true;
    decided.set(chunk.id, {
      ...chunk,
      rejected: true,
      provenance: {
        ...provenance,
        pack: {
          decision: "dropped",
          tokens: pack.tokens,
          reason: "budget",
          ...(pack.decision === "dropped" && pack.remoteReason !== undefined
            ? { remoteReason: pack.remoteReason }
            : {}),
        },
      },
    });
  }
  return candidates.map((chunk) => decided.get(chunk.id)!);
}

const packedInOrder = (chunks: readonly RetrievedChunk[]) =>
  chunks
    .filter((c) => c.provenance?.pack.decision === "packed")
    .sort((a, b) => (a.provenance!.pack.order ?? 0) - (b.provenance!.pack.order ?? 0));

export interface RepackConformance {
  repack: "exact" | "approximate";
  /** Why the shared packer does not reproduce the remote packed set; for the run's warning. */
  detail?: string;
}

/**
 * Re-packs a run at its executed budget and compares ids, order and running totals with what
 * the remote side packed. The remote packer is not the inspector's code, so this decides whether
 * budget previews are labelled exact or approximate (ARCHITECTURE §18.8, D-20).
 */
export function repackConformance(
  remote: readonly RetrievedChunk[],
  budgetTokens: number,
  rule: PackRule,
): RepackConformance {
  const theirs = packedInOrder(remote);
  const ours = packedInOrder(packToBudget(remote, budgetTokens, rule));
  const idsOf = (chunks: RetrievedChunk[]) => chunks.map((c) => c.id).join(", ") || "nothing";
  if (idsOf(theirs) !== idsOf(ours)) {
    return {
      repack: "approximate",
      detail: `the pipeline packed ${idsOf(theirs)}; the shared packer gives ${idsOf(ours)} under ${rule.strategy}`,
    };
  }
  const totalsOf = (chunks: RetrievedChunk[]) =>
    chunks.map((c) => c.provenance!.pack.runningTotal).join(", ");
  if (totalsOf(theirs) !== totalsOf(ours)) {
    return {
      repack: "approximate",
      detail: `the pipeline's running totals (${totalsOf(theirs)}) differ from the shared packer's (${totalsOf(ours)}) with an overhead of ${rule.overheadTokens}`,
    };
  }
  return { repack: "exact" };
}
