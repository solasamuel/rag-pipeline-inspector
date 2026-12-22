import { SCHEMA_VERSION } from "./schemas";
import type {
  Attribution,
  AttributionStatus,
  GenerationInfo,
  InspectionMetadata,
  InspectionPayload,
  PromptPayload,
  ResolvedQueryRequest,
  ResponsePayload,
  RetrievedChunk,
} from "./types";

/** First event: everything known once retrieval finishes. */
export interface RetrievalEventData {
  id: string;
  createdAt: string;
  query: string;
  request: ResolvedQueryRequest;
  retrievedChunks: RetrievedChunk[];
  metadata: Pick<
    InspectionMetadata,
    | "adapterName"
    | "adapterKind"
    | "nativeMetric"
    | "searchDurationMs"
    | "scoreHistogram"
    | "pipeline"
  >;
  warnings: string[];
}

export type GeneratedResponse = Omit<ResponsePayload, "attribution" | "attributionStatus">;

export interface StreamError {
  code: string;
  message: string;
  hint?: string;
  requestId?: string;
}

/**
 * Events of POST /query/stream, in order (ARCHITECTURE §5.2):
 * retrieval → prompt → delta* → generation_done → attribution → done, or error at any point.
 */
export type InspectionStreamEvent =
  | { event: "retrieval"; data: RetrievalEventData }
  | { event: "prompt"; data: { prompt: PromptPayload; warnings: string[] } }
  | { event: "delta"; data: { text: string } }
  | {
      event: "generation_done";
      data: {
        response: GeneratedResponse;
        generationDurationMs: number;
        warnings: string[];
        /** The provider that generated, as metadata.generation records it (§19.1). */
        generation?: GenerationInfo;
      };
    }
  | {
      event: "attribution";
      data: {
        attribution: Attribution[];
        attributionStatus: AttributionStatus;
        attributionDurationMs: number;
        warnings: string[];
      };
    }
  | { event: "done"; data: { payload: InspectionPayload } }
  | { event: "error"; data: { error: StreamError } };

/** Events emitted by the pipeline itself; the transport adds done and error. */
export type PipelineEvent = Exclude<InspectionStreamEvent, { event: "done" | "error" }>;

/** What a client has learned from the stream so far. */
export interface StreamProgress {
  retrieval?: RetrievalEventData;
  prompt?: { prompt: PromptPayload; warnings: string[] };
  /** Response text from the deltas received so far. */
  text: string;
  generation?: Extract<InspectionStreamEvent, { event: "generation_done" }>["data"];
  attribution?: Extract<InspectionStreamEvent, { event: "attribution" }>["data"];
  payload?: InspectionPayload;
}

export const emptyStreamProgress = (): StreamProgress => ({ text: "" });

export function reduceStream(
  progress: StreamProgress,
  event: InspectionStreamEvent,
): StreamProgress {
  switch (event.event) {
    case "retrieval":
      return { ...progress, retrieval: event.data };
    case "prompt":
      return { ...progress, prompt: event.data };
    case "delta":
      return { ...progress, text: progress.text + event.data.text };
    case "generation_done":
      return { ...progress, generation: event.data };
    case "attribution":
      return { ...progress, attribution: event.data };
    case "done":
      return { ...progress, payload: event.data.payload };
    case "error":
      return progress;
  }
}

/**
 * The payload as far as the stream has got: undefined until retrieval and prompt have arrived,
 * then a provisional payload whose response grows, and finally the server's own payload.
 */
export function payloadFromProgress(progress: StreamProgress): InspectionPayload | undefined {
  if (progress.payload) return progress.payload;
  const { retrieval, prompt, generation, attribution } = progress;
  if (!retrieval || !prompt) return undefined;
  const { id, createdAt, query, request, retrievedChunks, metadata } = retrieval;
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    createdAt,
    query,
    request,
    retrievedChunks,
    prompt: prompt.prompt,
    response: {
      ...(generation?.response ?? {
        text: progress.text,
        model: request.model,
        inputTokens: 0,
        outputTokens: 0,
        stopReason: null,
      }),
      attribution: attribution?.attribution ?? [],
      attributionStatus: attribution?.attributionStatus ?? "skipped",
    },
    metadata: {
      ...metadata,
      ...(generation?.generation ? { generation: generation.generation } : {}),
      generationDurationMs: generation?.generationDurationMs ?? 0,
      attributionDurationMs: attribution?.attributionDurationMs ?? 0,
      warnings: [
        ...new Set([
          ...retrieval.warnings,
          ...prompt.warnings,
          ...(generation?.warnings ?? []),
          ...(attribution?.warnings ?? []),
        ]),
      ],
    },
  };
}

export interface SseMessage {
  event: string;
  data: string;
}

/** Incremental Server-Sent Events parser: feed it text as it arrives. */
export function createSseParser(onMessage: (message: SseMessage) => void) {
  let buffer = "";
  let event = "";
  let data: string[] = [];

  const dispatch = () => {
    if (data.length > 0) onMessage({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
  };
  const line = (text: string) => {
    if (text === "") return dispatch();
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.search(/\r\n|\n|\r/)) !== -1) {
        // A trailing \r may be the first half of \r\n: wait for the next chunk.
        if (buffer[newline] === "\r" && newline === buffer.length - 1) break;
        const length = buffer.startsWith("\r\n", newline) ? 2 : 1;
        line(buffer.slice(0, newline));
        buffer = buffer.slice(newline + length);
      }
    },
    end() {
      if (buffer) line(buffer.replace(/\r$/, ""));
      buffer = "";
      dispatch();
    },
  };
}
