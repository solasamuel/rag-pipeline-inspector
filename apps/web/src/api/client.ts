import { InspectionPayloadSchema, createSseParser } from "@rpi/shared";
import type {
  AdapterSummary,
  AttributionOptions,
  ChunkOrdering,
  InspectionPayload,
  InspectionStreamEvent,
  QueryRequest,
  PlantedCanary,
  BatchResult,
  BatchExportFormat,
} from "@rpi/shared";
import type { BatchRequestBody } from "../components/ResearchBatch";

export interface ServerDefaults {
  topK: number;
  threshold: number;
  systemPromptTemplate: string;
  chunkOrdering: ChunkOrdering;
  attribution: AttributionOptions;
  model: string;
  maxTokens: number;
  generationEnabled: boolean;
  /** Provider ids a compare side can pick (§19.5); absent from older servers. */
  providers?: string[];
  /** Local-only mode (§12.8.3); absent from older servers. */
  localOnly?: boolean;
  /** Research mode (§20.1); present only when it is on. */
  research?: boolean;
}

export interface TokenCountRequest {
  system: string;
  user: string;
  model: string;
}

export interface TokenCount {
  inputTokens: number;
  model: string;
}

export interface ApiClient {
  getAdapters(): Promise<AdapterSummary[]>;
  /** Re-tests connectivity; rejects with ADAPTER_CONNECT_FAILED and a hint on failure. */
  connectAdapter(id: string): Promise<AdapterSummary>;
  getDefaults(): Promise<ServerDefaults>;
  query(request: QueryRequest, signal?: AbortSignal): Promise<InspectionPayload>;
  /**
   * POST /query/stream: reports each event as it arrives and resolves with the final payload.
   * Optional so test doubles and older servers can fall back to query().
   */
  queryStream?(
    request: QueryRequest,
    onEvent: (event: InspectionStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<InspectionPayload>;
  /** Claude's exact input token count for a prompt; needs an API key on the server. */
  countTokens(request: TokenCountRequest, signal?: AbortSignal): Promise<TokenCount>;
  /** Research mode: the canary registry of a checked test-corpus target (§20.3). */
  researchCanaries?(adapterId: string): Promise<PlantedCanary[]>;
  /** Research mode: runs a batch and resolves with its result (§20.4). */
  researchBatch?(body: BatchRequestBody): Promise<BatchResult>;
  /** Research mode: a batch export as a file. */
  researchExport?(id: string, format: BatchExportFormat): Promise<Blob>;
}

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  hint?: string;
  requestId?: string;
}

export class ApiError extends Error {
  override name = "ApiError";
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  readonly requestId: string | undefined;

  constructor({ status, code, message, hint, requestId }: ApiErrorInit) {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.requestId = requestId;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** Validate payloads against the shared schema (on in development). */
  validate?: boolean;
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

export function createApiClient({
  baseUrl,
  fetch: fetchImpl,
  validate = false,
}: ApiClientOptions): ApiClient {
  const doFetch = fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  async function send(path: string, init?: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, init);
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new ApiError({
        status: 0,
        code: "NETWORK_ERROR",
        message: `Cannot reach the inspector API at ${baseUrl || "this address"}`,
        // A same-origin client is the packaged CLI, which serves this page itself.
        hint: baseUrl
          ? "Start it with `pnpm dev` (the API listens on port 3333)."
          : "The inspector server has stopped. Start it again with `rag-pipeline-inspector`.",
      });
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        | { error?: { code: string; message: string; hint?: string; requestId?: string } }
        | undefined;
      const error = body?.error;
      throw new ApiError({
        status: response.status,
        code: error?.code ?? "HTTP_ERROR",
        message: error?.message ?? `Request failed with HTTP ${response.status}`,
        ...(error?.hint ? { hint: error.hint } : {}),
        ...(error?.requestId ? { requestId: error.requestId } : {}),
      });
    }
    return response;
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await send(path, init);
    return (await response.json().catch(() => undefined)) as T;
  }

  const checked = (payload: unknown): InspectionPayload => {
    if (!validate) return payload as InspectionPayload;
    const parsed = InspectionPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new ApiError({
        status: 200,
        code: "INVALID_RESPONSE",
        message: `Response does not match the inspection schema: ${issues}`,
      });
    }
    return parsed.data;
  };

  return {
    getAdapters: async () => (await request<{ adapters: AdapterSummary[] }>("/adapters")).adapters,
    connectAdapter: async (id) =>
      (
        await request<{ adapter: AdapterSummary }>(`/adapters/${encodeURIComponent(id)}/connect`, {
          method: "POST",
        })
      ).adapter,
    getDefaults: () => request<ServerDefaults>("/config/defaults"),
    researchCanaries: async (adapterId) =>
      (
        await request<{ canaries: PlantedCanary[] }>(
          `/research/targets/${encodeURIComponent(adapterId)}/canaries`,
        )
      ).canaries,
    researchBatch: async (body) =>
      (
        await request<{ batch: BatchResult }>("/research/batch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).batch,
    researchExport: async (id, format) =>
      (await send(`/research/batches/${encodeURIComponent(id)}/export?format=${format}`)).blob(),
    countTokens: (body, signal) =>
      request<TokenCount>("/tokens/count", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    async query(query, signal) {
      return checked(
        await request<unknown>("/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(query),
          ...(signal ? { signal } : {}),
        }),
      );
    },
    async queryStream(query, onEvent, signal) {
      const response = await send("/query/stream", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(query),
        ...(signal ? { signal } : {}),
      });
      let payload: InspectionPayload | undefined;
      // An error from handling an event (the server's error event, an invalid payload, the
      // caller's handler) is the run's outcome; only a body that stops early is an interruption.
      let failure: { error: unknown } | undefined;
      let ending = false;
      const parser = createSseParser(({ event, data }) => {
        if (payload || failure) return;
        let parsed: InspectionStreamEvent;
        try {
          parsed = { event, data: JSON.parse(data) } as InspectionStreamEvent;
        } catch {
          // An unterminated event at the end of the body was cut off: STREAM_INTERRUPTED below.
          if (ending) return;
          failure = {
            error: new ApiError({
              status: response.status,
              code: "INVALID_RESPONSE",
              message: `The "${event}" event of the inspection stream is not JSON`,
            }),
          };
          return;
        }
        if (parsed.event === "error") {
          const { code, message, hint, requestId } = parsed.data.error;
          failure = {
            error: new ApiError({
              status: response.status,
              code,
              message,
              ...(hint ? { hint } : {}),
              ...(requestId ? { requestId } : {}),
            }),
          };
          return;
        }
        try {
          if (parsed.event === "done") payload = checked(parsed.data.payload);
          onEvent(parsed);
        } catch (error) {
          failure = { error };
        }
      });
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          parser.push(value);
        }
        ending = true;
        parser.end();
      } catch (error) {
        // The body failed while being read: an interruption, unless the caller aborted.
        if (isAbort(error) || signal?.aborted) throw error;
      }
      if (failure) throw failure.error;
      if (!payload) {
        throw new ApiError({
          status: response.status,
          code: "STREAM_INTERRUPTED",
          message: "The inspection stream ended before the run finished",
          hint: "Re-run the query.",
        });
      }
      return payload;
    },
  };
}
