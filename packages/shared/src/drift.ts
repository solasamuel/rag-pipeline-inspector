import type { ChunkOrdering, ResolvedQueryRequest } from "./types";

export type DriftReason = "threshold" | "budget" | "template" | "ordering";

export interface ClientSettings {
  threshold: number;
  systemPromptTemplate: string;
  chunkOrdering: ChunkOrdering;
  /** Budget-selecting runs only: the budget the client re-packs at. */
  budgetTokens?: number;
}

export interface Drift {
  drifted: boolean;
  reasons: DriftReason[];
}

const THRESHOLD_EPSILON = 1e-9;

/** Whether the client's preview settings differ from what the payload was generated with. */
export function detectDrift(executed: ResolvedQueryRequest, client: ClientSettings): Drift {
  const reasons: DriftReason[] = [];
  // A run that selected by budget never consulted the threshold, so only the budget can drift.
  if (executed.budgetTokens === undefined) {
    if (Math.abs(client.threshold - executed.threshold) > THRESHOLD_EPSILON)
      reasons.push("threshold");
  } else if (client.budgetTokens !== undefined && client.budgetTokens !== executed.budgetTokens) {
    reasons.push("budget");
  }
  if (client.systemPromptTemplate !== executed.systemPromptTemplate) reasons.push("template");
  if (client.chunkOrdering !== executed.chunkOrdering) reasons.push("ordering");
  return { drifted: reasons.length > 0, reasons };
}
