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
import type { GenerateInput, GenerateResult } from "./generation";

export interface PipelineDeps {
  getAdapter: (id: string) => Promise<VectorStoreAdapter>;
  claude: { generate(input: GenerateInput): Promise<GenerateResult> };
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
 * Runs retrieval → prompt construction → generation and assembles the InspectionPayload.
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
      // Attribution arrives in M3 (EP-08).
      attribution: [],
      attributionStatus: "skipped",
      ...(error ? { error } : {}),
    },
    metadata: {
      adapterName: adapter.name,
      adapterKind: adapter.kind,
      nativeMetric: adapter.capabilities().nativeMetric,
      searchDurationMs,
      generationDurationMs,
      attributionDurationMs: 0,
      scoreHistogram: buildHistogram(retrievedChunks.map((c) => c.score)),
      warnings: [
        ...new Set([
          ...searchWarnings.warnings,
          ...promptWarnings,
          ...(generation?.warnings ?? []),
        ]),
      ],
    },
  };
}
