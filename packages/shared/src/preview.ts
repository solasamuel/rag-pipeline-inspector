import { detectDrift } from "./drift";
import type { ClientSettings } from "./drift";
import { orderChunks } from "./ordering";
import { packToBudget } from "./pack";
import { partitionCandidates } from "./partition";
import { buildPrompt } from "./prompt-builder";
import type { InspectionPayload, PackRule, PromptPayload, RetrievedChunk } from "./types";

export interface ChunkSelection {
  /** Accepted then rejected, ranked 1..n by score. */
  chunks: RetrievedChunk[];
  accepted: RetrievedChunk[];
  rejected: RetrievedChunk[];
  /** Candidates at or above the threshold that the Top K cap left out. */
  cappedByTopK: number;
}

/**
 * Re-partitions a payload's candidates at a new threshold with the server's partitioner, so the
 * threshold slider shows exactly what a re-run would accept (ARCHITECTURE §10.3).
 */
export function selectChunks(
  candidates: readonly RetrievedChunk[],
  { topK, threshold }: { topK: number; threshold: number },
): ChunkSelection {
  const chunks = partitionCandidates(
    candidates.map(({ rank: _rank, rejected: _rejected, ...candidate }) => candidate),
    { topK, threshold, includeRejected: true },
  );
  const accepted = chunks.filter((c) => !c.rejected);
  const rejected = chunks.filter((c) => c.rejected);
  return { chunks, accepted, rejected, cappedByTopK: candidates.length - chunks.length };
}

export interface BudgetSelection extends ChunkSelection {
  budgetTokens: number;
  /** The last packed chunk's running total, overhead included. */
  tokensUsed: number;
  /** The first chunk in fused order that the budget left out, and how many tokens it lacked. */
  nextInLine?: { chunk: RetrievedChunk; shortfall: number };
  /** Tokens (with overhead) of every candidate a budget can pack: not dropped for another reason. */
  repackableTokens: number;
  everyCandidatePacked: boolean;
}

const packOf = (chunk: RetrievedChunk) => chunk.provenance!.pack;
const repackable = (chunk: RetrievedChunk) =>
  packOf(chunk).decision === "packed" || packOf(chunk).reason === "budget";

/**
 * Partitions a pipeline run's candidates at a budget (ARCHITECTURE §18.8). Candidates keep their
 * fused rank; accepted chunks are in pack order. Pass the executed budget to get the remote
 * side's own partition back unchanged.
 */
export function selectByBudget(
  candidates: readonly RetrievedChunk[],
  budgetTokens: number,
  rule: PackRule,
  { executed = false }: { executed?: boolean } = {},
): BudgetSelection {
  const chunks = executed ? [...candidates] : packToBudget(candidates, budgetTokens, rule);
  const accepted = chunks
    .filter((c) => !c.rejected)
    .sort((a, b) => (packOf(a).order ?? 0) - (packOf(b).order ?? 0));
  const rejected = chunks.filter((c) => c.rejected);
  let next: BudgetSelection["nextInLine"];
  for (const chunk of chunks) {
    if (packOf(chunk).decision !== "dropped" || packOf(chunk).reason !== "budget") continue;
    const before = chunks
      .filter((c) => !c.rejected && c.rank < chunk.rank)
      .reduce((total, c) => total + packOf(c).tokens + rule.overheadTokens, 0);
    next = {
      chunk,
      shortfall: before + packOf(chunk).tokens + rule.overheadTokens - budgetTokens,
    };
    break;
  }
  const repackableTokens = chunks
    .filter(repackable)
    .reduce((total, c) => total + packOf(c).tokens + rule.overheadTokens, 0);
  return {
    chunks,
    accepted,
    rejected,
    cappedByTopK: 0,
    budgetTokens,
    tokensUsed: accepted.reduce((total, c) => total + packOf(c).tokens + rule.overheadTokens, 0),
    ...(next ? { nextInLine: next } : {}),
    repackableTokens,
    everyCandidatePacked: chunks.filter(repackable).every((c) => !c.rejected),
  };
}

export type PreviewSettings = ClientSettings;

export interface BudgetPreview extends Omit<BudgetSelection, keyof ChunkSelection> {
  /** True at the budget the pipeline ran with: the partition is the remote side's own. */
  executed: boolean;
}

export interface InspectionPreview extends ChunkSelection {
  prompt: PromptPayload;
  warnings: string[];
  /** Present for a run that selected by budget. */
  budget?: BudgetPreview;
}

/** The chunks and prompt a run with `settings` would produce, built from the payload alone. */
export function buildPreview(
  payload: InspectionPayload,
  settings: PreviewSettings,
): InspectionPreview {
  const { pipeline } = payload.metadata;
  const executedBudget = payload.request.budgetTokens;
  if (pipeline && executedBudget !== undefined) {
    const budgetTokens = settings.budgetTokens ?? executedBudget;
    const executed = budgetTokens === executedBudget;
    const { chunks, accepted, rejected, cappedByTopK, ...budget } = selectByBudget(
      payload.retrievedChunks,
      budgetTokens,
      pipeline.pack,
      { executed },
    );
    const selection = { chunks, accepted, rejected, cappedByTopK };
    const preview = { ...selection, budget: { ...budget, executed } };
    if (!detectDrift(payload.request, settings).drifted) {
      return { ...preview, prompt: payload.prompt, warnings: [] };
    }
    const { warnings, ...prompt } = buildPrompt({
      template: settings.systemPromptTemplate,
      chunks: orderChunks(accepted, settings.chunkOrdering),
      query: payload.query,
    });
    return { ...preview, prompt, warnings };
  }
  const selection = selectChunks(payload.retrievedChunks, {
    topK: payload.request.topK,
    threshold: settings.threshold,
  });
  if (!detectDrift(payload.request, settings).drifted) {
    // Unchanged settings: show what was actually sent, never a reconstruction.
    return { ...selection, prompt: payload.prompt, warnings: [] };
  }
  const { warnings, ...prompt } = buildPrompt({
    template: settings.systemPromptTemplate,
    chunks: orderChunks(selection.accepted, settings.chunkOrdering),
    query: payload.query,
  });
  return { ...selection, prompt, warnings };
}
