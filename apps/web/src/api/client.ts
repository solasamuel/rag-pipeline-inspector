import { InspectionPayloadSchema } from "@rpi/shared";
import type {
  AdapterSummary,
  AttributionOptions,
  ChunkOrdering,
  InspectionPayload,
  QueryRequest,
} from "@rpi/shared";

export interface ServerDefaults {
  topK: number;
  threshold: number;
  systemPromptTemplate: string;
  chunkOrdering: ChunkOrdering;
  attribution: AttributionOptions;
  model: string;
  maxTokens: number;
  generationEnabled: boolean;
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
  /** Claude's exact input token count for a prompt; needs an API key on the server. */
  countTokens(request: TokenCountRequest, signal?: AbortSignal): Promise<TokenCount>;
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

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, init);
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new ApiError({
        status: 0,
        code: "NETWORK_ERROR",
        message: `Cannot reach the inspector API at ${baseUrl}`,
        hint: "Start it with `pnpm dev` (the API listens on port 3333).",
      });
    }
    const body = (await response.json().catch(() => undefined)) as
      { error?: { code: string; message: string; hint?: string; requestId?: string } } | undefined;
    if (!response.ok) {
      const error = body?.error;
      throw new ApiError({
        status: response.status,
        code: error?.code ?? "HTTP_ERROR",
        message: error?.message ?? `Request failed with HTTP ${response.status}`,
        ...(error?.hint ? { hint: error.hint } : {}),
        ...(error?.requestId ? { requestId: error.requestId } : {}),
      });
    }
    return body as T;
  }

  return {
    getAdapters: async () => (await request<{ adapters: AdapterSummary[] }>("/adapters")).adapters,
    connectAdapter: async (id) =>
      (
        await request<{ adapter: AdapterSummary }>(`/adapters/${encodeURIComponent(id)}/connect`, {
          method: "POST",
        })
      ).adapter,
    getDefaults: () => request<ServerDefaults>("/config/defaults"),
    countTokens: (body, signal) =>
      request<TokenCount>("/tokens/count", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    async query(query, signal) {
      const payload = await request<unknown>("/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(query),
        ...(signal ? { signal } : {}),
      });
      if (!validate) return payload as InspectionPayload;
      const parsed = InspectionPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ");
        throw new ApiError({
          status: 200,
          code: "INVALID_RESPONSE",
          message: `Response does not match the inspection schema: ${issues}`,
        });
      }
      return parsed.data;
    },
  };
}
