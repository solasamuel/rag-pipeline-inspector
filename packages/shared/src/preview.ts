import { orderChunks } from "./ordering";
import { partitionCandidates } from "./partition";
import { buildPrompt } from "./prompt-builder";
import type { ChunkOrdering, InspectionPayload, PromptPayload, RetrievedChunk } from "./types";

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

export interface PreviewSettings {
  threshold: number;
  systemPromptTemplate: string;
  chunkOrdering: ChunkOrdering;
}

export interface InspectionPreview extends ChunkSelection {
  prompt: PromptPayload;
  warnings: string[];
}

/** The chunks and prompt a run with `settings` would produce, built from the payload alone. */
export function buildPreview(
  payload: InspectionPayload,
  settings: PreviewSettings,
): InspectionPreview {
  const selection = selectChunks(payload.retrievedChunks, {
    topK: payload.request.topK,
    threshold: settings.threshold,
  });
  const { request } = payload;
  if (
    Math.abs(settings.threshold - request.threshold) <= 1e-9 &&
    settings.systemPromptTemplate === request.systemPromptTemplate &&
    settings.chunkOrdering === request.chunkOrdering
  ) {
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
