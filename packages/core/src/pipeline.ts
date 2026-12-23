import {
  AdapterError,
  AppError,
  GenerationError,
  SCHEMA_VERSION,
  ValidationError,
  buildHistogram,
  buildPrompt,
  createWarningCollector,
  orderChunks,
  selectionOf,
} from "@rpi/shared";
import type {
  EndpointClass,
  InspectionPayload,
  PipelineEvent,
  ResolvedQueryRequest,
  ResponsePayload,
  RetrievalPipelineInfo,
  RetrievedChunk,
  StageError,
  TokenFigure,
} from "@rpi/shared";
import type { VectorStoreAdapter } from "./adapters";
import { attributeResponse } from "./attribution";
import type { AttributeResult } from "./attribution";
import type {
  ContextWindow,
  GenerateInput,
  GenerateResult,
  GenerationProvider,
  ToolCaller,
} from "./generation";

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

type Generator =
  | {
      /** The generator (ARCHITECTURE §19.1); each run records its id and endpoint class. */
      generation: Pick<
        GenerationProvider,
        "id" | "endpointClass" | "generate" | "structured" | "tokenCounter" | "contextWindow"
      >;
      claude?: never;
    }
  | {
      /**
       * A bare Claude client, as before §19. callTool powers the Claude attribution pass; without
       * it only direct quotes are attributed.
       */
      claude: { generate(input: GenerateInput): Promise<GenerateResult> } & Partial<ToolCaller>;
      generation?: never;
    };

export type PipelineDeps = Generator & {
  getAdapter: (id: string) => Promise<VectorStoreAdapter>;
  attribution?: { model: string; minMatch?: number; timeoutMs?: number };
  /** Monotonic milliseconds. */
  clock?: () => number;
  newId?: () => string;
  now?: () => Date;
  onStage?: (event: StageEvent) => void;
  /** Where a bare Claude client's endpoint is; a provider names its own (§12.8.1). */
  generationEndpointClass?: EndpointClass;
};

export const SMALL_MODEL_WARNING =
  "Attribution pass 2 was produced by a local model and may be unreliable";

const FIGURE_SOURCE: Record<TokenFigure["source"], string> = {
  "provider-tokeniser": "server tokeniser",
  estimate: "estimate",
  "claude-count": "Claude count",
  "remote-pipeline": "remote pipeline",
};
const WINDOW_SOURCE: Record<ContextWindow["source"], string> = {
  props: "server /props",
  config: "configuration",
};

/**
 * Context headroom (ARCHITECTURE §19.3): a prompt the server's own tokeniser puts over the window
 * is not sent; prompt plus maxTokens over the window is a warning. An estimate never refuses.
 */
function checkHeadroom(
  figure: TokenFigure | undefined,
  window: ContextWindow | undefined,
  maxTokens: number,
): { refused?: GenerationError; warning?: string } | undefined {
  if (!figure || !window) return undefined;
  if (figure.source === "provider-tokeniser" && figure.tokens > window.tokens) {
    return {
      refused: new GenerationError(
        "GENERATION_FAILED",
        `The prompt is ${figure.tokens} tokens (${FIGURE_SOURCE[figure.source]}), over the ${window.tokens}-token context window (${WINDOW_SOURCE[window.source]}): it was not sent`,
        {
          hint: "Lower the threshold or Top K, or the budget for a budget-selecting pipeline, and re-run.",
        },
      ),
    };
  }
  if (figure.tokens + maxTokens > window.tokens) {
    return {
      warning: `The prompt (${figure.tokens} tokens) plus maxTokens (${maxTokens}) exceeds the ${window.tokens}-token context window; the answer may be cut short.`,
    };
  }
  return undefined;
}

/** Attribution pass 2 through whichever structured capability the generator offers (§19.4). */
function toolCallerOf(deps: PipelineDeps): ToolCaller | undefined {
  if (deps.generation) {
    const { structured } = deps.generation;
    if (!structured) return undefined;
    return {
      callTool: async (input) => {
        const { output, stopReason } = await structured.call(input);
        return { toolInput: output, stopReason };
      },
    };
  }
  const { claude } = deps;
  return claude.callTool ? { callTool: (input) => claude.callTool!(input) } : undefined;
}

export type InspectionRequest = ResolvedQueryRequest & {
  query: string;
  /** Whether the caller named chunkOrdering; a budget-selecting run otherwise keeps pack order. */
  chunkOrderingRequested?: boolean;
};

type SkipReason = NonNullable<ResponsePayload["skipped"]>["reason"];

/** The content egress rule (ARCHITECTURE §12.8.4): why a run must stop after the prompt, if it must. */
function skipReasonFor(
  adapter: VectorStoreAdapter,
  endpoint: EndpointClass,
): SkipReason | undefined {
  switch (adapter.contentEgress) {
    case "skip":
      return "adapter_retrieval_only";
    case "private":
      return endpoint === "public" ? "provider_not_private" : undefined;
    default:
      return undefined;
  }
}

/** Retrieval log fields for a pipeline run: counts, ids and codes only, never paths or text. */
function pipelineFields(info: RetrievalPipelineInfo, chunks: readonly RetrievedChunk[]) {
  return {
    profile: info.profile,
    apiVersion: info.apiVersion,
    indexVersion: info.indexVersion,
    ...Object.fromEntries(info.stages.map((stage) => [stage.id, stage.returned])),
    fused: chunks.length,
    packed: chunks.filter((c) => c.provenance?.pack.decision === "packed").length,
    budget: info.budget.requested,
    tokensUsed: info.budget.used,
    repack: info.repack,
  };
}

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
  const { query, chunkOrderingRequested, ...requested } = request;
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
  let pipeline: RetrievalPipelineInfo | undefined;
  try {
    retrievedChunks = await adapter.search(
      query,
      {
        topK: request.topK,
        threshold: request.threshold,
        includeRejected: true,
        ...(request.budgetTokens !== undefined ? { budgetTokens: request.budgetTokens } : {}),
      },
      {
        warn: searchWarnings.warn,
        reportPipeline: (info) => {
          pipeline = info;
        },
        traceId: id,
        ...(signal ? { signal } : {}),
      },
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
    ...(pipeline ? pipelineFields(pipeline, retrievedChunks) : {}),
  });
  // A budget-selecting run keeps the order the pipeline packed in, unless the caller named one,
  // and records the budget the pipeline actually used.
  const resolved: ResolvedQueryRequest = {
    ...requested,
    ...(selection === "budget" && !chunkOrderingRequested ? { chunkOrdering: "pipeline" } : {}),
    ...(pipeline ? { budgetTokens: pipeline.budget.requested } : {}),
  };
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
        ...(pipeline ? { pipeline } : {}),
      },
      warnings: [...searchWarnings.warnings],
    },
  });

  const promptStart = clock();
  stage({ stage: "prompt", phase: "start" });
  const accepted = orderChunks(
    retrievedChunks.filter((c) => !c.rejected),
    resolved.chunkOrdering,
  );
  const { warnings: promptWarnings, ...prompt } = buildPrompt({
    template: request.systemPromptTemplate,
    chunks: accepted,
    query,
  });
  end("prompt", clock() - promptStart, true, {
    chunks: accepted.length,
    tokenEstimate: prompt.tokenEstimate,
    ordering: resolved.chunkOrdering,
  });
  onEvent({ event: "prompt", data: { prompt, warnings: promptWarnings } });

  const generator = deps.generation ?? deps.claude;
  const endpointClass = deps.generation?.endpointClass ?? deps.generationEndpointClass ?? "public";
  const skipped = skipReasonFor(adapter, endpointClass);
  const generationStart = clock();
  stage({ stage: "generation", phase: "start" });
  let generation: GenerateResult | undefined;
  let error: StageError | undefined;
  let promptTokens: TokenFigure | undefined;
  let contextWindow: ContextWindow | undefined;
  const headroomWarnings: string[] = [];
  // A skipped run makes no generation, attribution or token-count call (§12.8.4).
  if (!skipped && deps.generation) {
    const counted = { signal, traceId: id };
    [promptTokens, contextWindow] = await Promise.all([
      deps.generation.tokenCounter?.count({
        system: prompt.systemPrompt,
        user: prompt.userMessage,
        model: request.model,
        ...counted,
      }),
      deps.generation.contextWindow?.(counted),
    ]);
    const headroom = checkHeadroom(promptTokens, contextWindow, request.maxTokens);
    if (headroom?.refused) error = toStageError(headroom.refused);
    if (headroom?.warning) headroomWarnings.push(headroom.warning);
  }
  if (!skipped && !error) {
    try {
      generation = await generator.generate({
        system: prompt.systemPrompt,
        user: prompt.userMessage,
        model: request.model,
        maxTokens: request.maxTokens,
        onDelta: (text) => onEvent({ event: "delta", data: { text } }),
        traceId: id,
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      error = toStageError(cause);
    }
  }
  const generationDurationMs = skipped ? 0 : clock() - generationStart;
  end("generation", generationDurationMs, !error, {
    ...(skipped ? { skipped } : {}),
    ...(deps.generation ? { provider: deps.generation.id, endpointClass } : {}),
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
    ...(skipped ? { skipped: { reason: skipped } } : {}),
  };
  const generationInfo = deps.generation
    ? {
        providerId: deps.generation.id,
        endpointClass,
        ...(contextWindow ? { contextWindow } : {}),
        ...(promptTokens ? { promptTokens } : {}),
        ...(generation?.timings ? { timings: generation.timings } : {}),
      }
    : undefined;
  const generationWarnings = [...headroomWarnings, ...(generation?.warnings ?? [])];
  onEvent({
    event: "generation_done",
    data: {
      response: generated,
      generationDurationMs,
      warnings: generationWarnings,
      ...(generationInfo ? { generation: generationInfo } : {}),
    },
  });

  const attributionStart = clock();
  stage({ stage: "attribution", phase: "start" });
  let attribution: AttributeResult = { attribution: [], status: "skipped", warnings: [] };
  if (generation) {
    const caller = toolCallerOf(deps);
    attribution = await attributeResponse({
      text: generation.text,
      chunks: accepted,
      options: request.attribution,
      model: deps.attribution?.model ?? request.model,
      ...(caller ? { caller } : {}),
      traceId: id,
      ...(deps.generation?.structured?.kind === "openai-json-schema"
        ? { pass2Warning: SMALL_MODEL_WARNING }
        : {}),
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
      ...(pipeline ? { pipeline } : {}),
      ...(generationInfo ? { generation: generationInfo } : {}),
      warnings: [
        ...new Set([
          ...searchWarnings.warnings,
          ...promptWarnings,
          ...generationWarnings,
          ...attribution.warnings,
        ]),
      ],
    },
  };
}
