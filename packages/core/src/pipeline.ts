import {
  AdapterError,
  AppError,
  SCHEMA_VERSION,
  ValidationError,
  buildHistogram,
  buildPrompt,
  createWarningCollector,
  orderChunks,
  selectionOf,
} from "@rpi/shared";
import type {
  InspectionPayload,
  PipelineEvent,
  ResolvedQueryRequest,
  RetrievedChunk,
  StageError,
} from "@rpi/shared";
import type { VectorStoreAdapter } from "./adapters";
import { attributeResponse } from "./attribution";
import type { AttributeResult } from "./attribution";
import type { GenerateInput, GenerateResult, ToolCaller } from "./generation";

export type PipelineStage = "retrieval" | "prompt" | "generation" | "attribution";

/** Stage boundaries for logs. Fields are counts, ids and codes only, never content. */
export type StageEvent =
  | { stage: PipelineStage; phase: "start" }
  | {
      stage: PipelineStage;
      phase: "end";
      durationMs: number;
      ok: boolean;
      fields: Record<string, string | number | null>;
    };

export interface PipelineDeps {
  getAdapter: (id: string) => Promise<VectorStoreAdapter>;
  /** callTool powers the Claude attribution pass; without it only direct quotes are attributed. */
  claude: { generate(input: GenerateInput): Promise<GenerateResult> } & Partial<ToolCaller>;
  attribution?: { model: string; minMatch?: number; timeoutMs?: number };
  /** Monotonic milliseconds. */
  clock?: () => number;
  newId?: () => string;
  now?: () => Date;
  onStage?: (event: StageEvent) => void;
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
 * `onEvent` receives each stage's result as soon as it is known, for POST /query/stream.
 */
export async function runInspection(
  deps: PipelineDeps,
  request: InspectionRequest,
  signal?: AbortSignal,
  onEvent: (event: PipelineEvent) => void = () => {},
): Promise<InspectionPayload> {
  const clock = deps.clock ?? (() => performance.now());
  const { query, ...resolved } = request;
  const id = deps.newId?.() ?? crypto.randomUUID();
  const createdAt = (deps.now?.() ?? new Date()).toISOString();
  const stage = deps.onStage ?? (() => {});
  const end = (
    name: PipelineStage,
    durationMs: number,
    ok: boolean,
    fields: Record<string, string | number | null>,
  ) =>
    stage({ stage: name, phase: "end", durationMs: Math.round(durationMs * 10) / 10, ok, fields });

  const searchWarnings = createWarningCollector();
  const searchStart = clock();
  stage({ stage: "retrieval", phase: "start" });
  let adapter: VectorStoreAdapter;
  let retrievedChunks: RetrievedChunk[];
  try {
    adapter = await deps.getAdapter(request.adapterId);
  } catch (cause) {
    end("retrieval", clock() - searchStart, false, {
      adapter: request.adapterId,
      errorCode: cause instanceof AppError ? cause.code : "INTERNAL_ERROR",
    });
    throw cause;
  }
  const selection = selectionOf(adapter.capabilities());
  if (request.budgetTokens !== undefined && selection !== "budget") {
    end("retrieval", clock() - searchStart, false, {
      adapter: request.adapterId,
      adapterKind: adapter.kind,
      errorCode: "VALIDATION_ERROR",
    });
    throw new ValidationError(
      `budgetTokens applies to adapters that select by budget; adapter "${request.adapterId}" selects by ${selection}`,
      { hint: "Use topK and threshold with this adapter." },
    );
  }
  try {
    retrievedChunks = await adapter.search(
      query,
      { topK: request.topK, threshold: request.threshold, includeRejected: true },
      { warn: searchWarnings.warn, ...(signal ? { signal } : {}) },
    );
  } catch (cause) {
    const error =
      cause instanceof AppError
        ? cause
        : new AdapterError(
            "RETRIEVAL_FAILED",
            `${adapter.name} search failed: ${(cause as Error).message}`,
            { adapterKind: adapter.kind, cause },
          );
    end("retrieval", clock() - searchStart, false, {
      adapter: request.adapterId,
      adapterKind: adapter.kind,
      errorCode: error.code,
    });
    throw error;
  }
  const searchDurationMs = clock() - searchStart;
  end("retrieval", searchDurationMs, true, {
    adapter: request.adapterId,
    adapterKind: adapter.kind,
    chunks: retrievedChunks.length,
    accepted: retrievedChunks.filter((c) => !c.rejected).length,
  });
  const scoreHistogram = buildHistogram(retrievedChunks.map((c) => c.score));
  const nativeMetric = adapter.capabilities().nativeMetric;
  onEvent({
    event: "retrieval",
    data: {
      id,
      createdAt,
      query,
      request: resolved,
      retrievedChunks,
      metadata: {
        adapterName: adapter.name,
        adapterKind: adapter.kind,
        nativeMetric,
        searchDurationMs,
        scoreHistogram,
      },
      warnings: [...searchWarnings.warnings],
    },
  });

  const promptStart = clock();
  stage({ stage: "prompt", phase: "start" });
  const accepted = orderChunks(
    retrievedChunks.filter((c) => !c.rejected),
    request.chunkOrdering,
  );
  const { warnings: promptWarnings, ...prompt } = buildPrompt({
    template: request.systemPromptTemplate,
    chunks: accepted,
    query,
  });
  end("prompt", clock() - promptStart, true, {
    chunks: accepted.length,
    tokenEstimate: prompt.tokenEstimate,
    ordering: request.chunkOrdering,
  });
  onEvent({ event: "prompt", data: { prompt, warnings: promptWarnings } });

  const generationStart = clock();
  stage({ stage: "generation", phase: "start" });
  let generation: GenerateResult | undefined;
  let error: StageError | undefined;
  try {
    generation = await deps.claude.generate({
      system: prompt.systemPrompt,
      user: prompt.userMessage,
      model: request.model,
      maxTokens: request.maxTokens,
      onDelta: (text) => onEvent({ event: "delta", data: { text } }),
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    error = toStageError(cause);
  }
  const generationDurationMs = clock() - generationStart;
  end("generation", generationDurationMs, !error, {
    model: generation?.model ?? request.model,
    inputTokens: generation?.inputTokens ?? 0,
    outputTokens: generation?.outputTokens ?? 0,
    stopReason: generation?.stopReason ?? null,
    ...(error ? { errorCode: error.code } : {}),
  });
  const generated = {
    text: generation?.text ?? "",
    model: generation?.model ?? request.model,
    inputTokens: generation?.inputTokens ?? 0,
    outputTokens: generation?.outputTokens ?? 0,
    stopReason: generation?.stopReason ?? null,
    ...(error ? { error } : {}),
  };
  onEvent({
    event: "generation_done",
    data: { response: generated, generationDurationMs, warnings: generation?.warnings ?? [] },
  });

  const attributionStart = clock();
  stage({ stage: "attribution", phase: "start" });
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
  end("attribution", attributionDurationMs, attribution.status !== "failed", {
    status: attribution.status,
    sentences: attribution.attribution.length,
  });
  onEvent({
    event: "attribution",
    data: {
      attribution: attribution.attribution,
      attributionStatus: attribution.status,
      attributionDurationMs,
      warnings: attribution.warnings,
    },
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    createdAt,
    query,
    request: resolved,
    retrievedChunks,
    prompt,
    response: {
      ...generated,
      attribution: attribution.attribution,
      attributionStatus: attribution.status,
    },
    metadata: {
      adapterName: adapter.name,
      adapterKind: adapter.kind,
      nativeMetric,
      searchDurationMs,
      generationDurationMs,
      attributionDurationMs,
      scoreHistogram,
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
