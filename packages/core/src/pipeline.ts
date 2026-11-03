import {
  AdapterError,
  AppError,
  buildHistogram,
  buildPrompt,
  createWarningCollector,
  orderChunks,
} from "@rpi/shared";
import type {
  InspectionPayload,
  ResolvedQueryRequest,
  RetrievedChunk,
  StageError,
} from "@rpi/shared";
import type { VectorStoreAdapter } from "./adapters";
import { attributeResponse } from "./attribution";
import type { AttributeResult } from "./attribution";
import type { GenerateInput, GenerateResult, ToolCaller } from "./generation";

export interface PipelineDeps {
  getAdapter: (id: string) => Promise<VectorStoreAdapter>;
  /** callTool powers the Claude attribution pass; without it only direct quotes are attributed. */
  claude: { generate(input: GenerateInput): Promise<GenerateResult> } & Partial<ToolCaller>;
  attribution?: { model: string; minMatch?: number; timeoutMs?: number };
  /** Monotonic milliseconds. */
  clock?: () => number;
  newId?: () => string;
  now?: () => Date;
}

export type InspectionRequest = ResolvedQueryRequest & { query: string };

function toStageError(error: unknown): StageError {
  if (error instanceof AppError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  return { code: "GENERATION_FAILED", message: (error as Error)?.message ?? String(error) };
}

/**
 * Runs retrieval → prompt construction → generation → attribution and assembles the payload.
 * Fail-soft after retrieval: a generation error still returns chunks and prompt (ARCHITECTURE §5.1).
 */
export async function runInspection(
  deps: PipelineDeps,
  request: InspectionRequest,
  signal?: AbortSignal,
): Promise<InspectionPayload> {
  const clock = deps.clock ?? (() => performance.now());
  const { query, ...resolved } = request;
  const adapter = await deps.getAdapter(request.adapterId);

  const searchWarnings = createWarningCollector();
  const searchStart = clock();
  let retrievedChunks: RetrievedChunk[];
  try {
    retrievedChunks = await adapter.search(
      query,
      { topK: request.topK, threshold: request.threshold, includeRejected: true },
      { warn: searchWarnings.warn, ...(signal ? { signal } : {}) },
    );
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AdapterError(
      "RETRIEVAL_FAILED",
      `${adapter.name} search failed: ${(cause as Error).message}`,
      {
        adapterKind: adapter.kind,
        cause,
      },
    );
  }
  const searchDurationMs = clock() - searchStart;

  const accepted = orderChunks(
    retrievedChunks.filter((c) => !c.rejected),
    request.chunkOrdering,
  );
  const { warnings: promptWarnings, ...prompt } = buildPrompt({
    template: request.systemPromptTemplate,
    chunks: accepted,
    query,
  });

  const generationStart = clock();
  let generation: GenerateResult | undefined;
  let error: StageError | undefined;
  try {
    generation = await deps.claude.generate({
      system: prompt.systemPrompt,
      user: prompt.userMessage,
      model: request.model,
      maxTokens: request.maxTokens,
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    error = toStageError(cause);
  }
  const generationDurationMs = clock() - generationStart;

  const attributionStart = clock();
  let attribution: AttributeResult = { attribution: [], status: "skipped", warnings: [] };
  if (generation) {
    const { claude } = deps;
    attribution = await attributeResponse({
      text: generation.text,
      chunks: accepted,
      options: request.attribution,
      model: deps.attribution?.model ?? request.model,
      ...(claude.callTool ? { caller: { callTool: (input) => claude.callTool!(input) } } : {}),
      ...(deps.attribution?.minMatch ? { minMatch: deps.attribution.minMatch } : {}),
      ...(deps.attribution?.timeoutMs ? { timeoutMs: deps.attribution.timeoutMs } : {}),
      ...(signal ? { signal } : {}),
    });
  }
  const attributionDurationMs = generation ? clock() - attributionStart : 0;

  return {
    schemaVersion: "1",
    id: deps.newId?.() ?? crypto.randomUUID(),
    createdAt: (deps.now?.() ?? new Date()).toISOString(),
    query,
    request: resolved,
    retrievedChunks,
    prompt,
    response: {
      text: generation?.text ?? "",
      model: generation?.model ?? request.model,
      inputTokens: generation?.inputTokens ?? 0,
      outputTokens: generation?.outputTokens ?? 0,
      stopReason: generation?.stopReason ?? null,
      attribution: attribution.attribution,
      attributionStatus: attribution.status,
      ...(error ? { error } : {}),
    },
    metadata: {
      adapterName: adapter.name,
      adapterKind: adapter.kind,
      nativeMetric: adapter.capabilities().nativeMetric,
      searchDurationMs,
      generationDurationMs,
      attributionDurationMs,
      scoreHistogram: buildHistogram(retrievedChunks.map((c) => c.score)),
      warnings: [
        ...new Set([
          ...searchWarnings.warnings,
          ...promptWarnings,
          ...(generation?.warnings ?? []),
          ...attribution.warnings,
        ]),
      ],
    },
  };
}
