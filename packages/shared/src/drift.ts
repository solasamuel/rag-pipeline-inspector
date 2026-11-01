import type { ChunkOrdering, ResolvedQueryRequest } from "./types";

export type DriftReason = "threshold" | "template" | "ordering";

export interface ClientSettings {
  threshold: number;
  systemPromptTemplate: string;
  chunkOrdering: ChunkOrdering;
}

export interface Drift {
  drifted: boolean;
  reasons: DriftReason[];
}

const THRESHOLD_EPSILON = 1e-9;

/** Whether the client's preview settings differ from what the payload was generated with. */
export function detectDrift(executed: ResolvedQueryRequest, client: ClientSettings): Drift {
  const reasons: DriftReason[] = [];
  if (Math.abs(client.threshold - executed.threshold) > THRESHOLD_EPSILON)
    reasons.push("threshold");
  if (client.systemPromptTemplate !== executed.systemPromptTemplate) reasons.push("template");
  if (client.chunkOrdering !== executed.chunkOrdering) reasons.push("ordering");
  return { drifted: reasons.length > 0, reasons };
}
