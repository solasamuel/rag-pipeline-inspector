import { EndpointError, checkEndpointUrl, hostOf } from "./endpoint";

export type GuardRule =
  | "origin"
  | "redirect"
  | "body_cap"
  | "content_type"
  | "not_json"
  | "timeout"
  | "aborted"
  | "tls"
  | "network"
  | "proxy"
  | "header";

/** An outbound call that the policy refused or that failed in transport (ARCHITECTURE §12.8.2). */
export class GuardedFetchError extends Error {
  override name = "GuardedFetchError";
  readonly status: number | undefined;
  /** The transport's own code, e.g. ECONNREFUSED or ENOTFOUND. */
  readonly code: string | undefined;

  constructor(
    readonly rule: GuardRule,
    message: string,
    options: { status?: number; code?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.status = options.status;
    this.code = options.code;
  }
}

export interface GuardedFetchOptions {
  /** The one endpoint this guard may call: scheme, host and port, with an optional path prefix. */
  baseUrl: string;
  /** Hard cap on a response body, in bytes, whatever Content-Length says. */
  maxResponseBytes: number;
  /** Deadline for one call, from the request to the last byte of the body. */
  timeoutMs: number;
  fetch?: typeof fetch;
  insecureHttpHosts?: readonly string[];
  /** Full Authorization value, sent only to the allowed origin. */
  authorization?: string;
  /** Name of the header that carries a run's id on calls made for that run (§12.8.5). */
  traceHeader?: string;
  /** Fixed headers from configuration; names must match x-[a-z0-9-]{1,48}. */
  extraHeaders?: Readonly<Record<string, string>>;
  /** Inspector version for the User-Agent. */
  version?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface GuardedRequest {
  method?: "GET" | "POST";
  /** A constant path under the base URL. Anything that resolves to another origin is refused. */
  path: string;
  /** Sent as JSON. */
  body?: unknown;
  signal?: AbortSignal;
  /** The run's id; sent only when the guard has a traceHeader. */
  traceId?: string;
  timeoutMs?: number;
  accept?: "application/json" | "text/event-stream";
}

export interface GuardedResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  /** The body in pieces, aborted at the byte cap. */
  chunks(): AsyncGenerator<Uint8Array, void, void>;
  text(): Promise<string>;
  /** Requires Content-Type application/json and a body that parses. */
  json(): Promise<unknown>;
}

export interface GuardedFetch {
  readonly origin: string;
  readonly host: string;
  /** Set when the endpoint is plain http off loopback; callers add it to every run's warnings. */
  readonly insecureWarning: string | undefined;
  request(request: GuardedRequest): Promise<GuardedResponse>;
}

export const EXTRA_HEADER_NAME = /^x-[a-z0-9-]{1,48}$/;
const TRACE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const TLS_CODES =
  /^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_UNTRUSTED|ERR_TLS_|ERR_SSL_|EPROTO)/;

function codeOf(error: unknown): string | undefined {
  for (
    let e = error as { code?: unknown; cause?: unknown } | undefined, depth = 0;
    e && depth < 5;
    depth++
  ) {
    if (typeof e.code === "string") return e.code;
    e = e.cause as typeof e;
  }
  return undefined;
}

export function assertHeaderName(name: string, what: string): void {
  if (!EXTRA_HEADER_NAME.test(name)) {
    throw new GuardedFetchError(
      "header",
      `${what} "${name}" is not allowed: header names must match x-[a-z0-9-]{1,48}`,
    );
  }
}

/**
 * The one way the inspector calls an address an operator configured: a remote pipeline, an
 * embedding endpoint, a model server (ARCHITECTURE §12.8.2). Built for one origin; a call to any
 * other throws before a socket is opened. No redirect is followed, so a credential is never
 * presented to a second host. Bodies are read as a stream and aborted at a byte cap. Headers are a
 * fixed set and none is derived from a query, chunk, prompt or response. There is no switch for
 * certificate verification; a private authority is trusted through NODE_EXTRA_CA_CERTS.
 */
export function createGuardedFetch(options: GuardedFetchOptions): GuardedFetch {
  const { url: base, origin, insecure } = checkEndpointUrl(options.baseUrl, options);
  const env = options.env ?? process.env;
  // Node's fetch ignores HTTP_PROXY and HTTPS_PROXY unless it is told to use them (rule 9).
  if (
    env.NODE_USE_ENV_PROXY &&
    (env.HTTP_PROXY || env.HTTPS_PROXY || env.http_proxy || env.https_proxy)
  ) {
    throw new GuardedFetchError(
      "proxy",
      "NODE_USE_ENV_PROXY is set with HTTP_PROXY or HTTPS_PROXY: calls to configured endpoints are never sent through an environment proxy. Unset NODE_USE_ENV_PROXY.",
    );
  }
  if (options.traceHeader !== undefined) assertHeaderName(options.traceHeader, "traceHeader");
  for (const name of Object.keys(options.extraHeaders ?? {})) assertHeaderName(name, "Header");

  const fetchImpl =
    options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const prefix = base.pathname.replace(/\/+$/, "");
  const host = hostOf(base);
  const cap = options.maxResponseBytes;

  const resolve = (path: string): URL => {
    let target: URL;
    try {
      // A plain absolute path is appended to the prefix; anything else is resolved as written,
      // so that an absolute or scheme-relative URL shows its real origin to the check below.
      target = /^\/(?!\/)/.test(path) ? new URL(prefix + path, origin) : new URL(path, base);
    } catch {
      throw new GuardedFetchError("origin", "The request path is not a valid URL path");
    }
    if (target.origin !== origin) {
      throw new GuardedFetchError(
        "origin",
        `Refused a call to ${target.origin}: only ${origin} is allowed for this endpoint`,
      );
    }
    return target;
  };

  async function request(req: GuardedRequest): Promise<GuardedResponse> {
    const target = resolve(req.path);
    if (req.traceId !== undefined && options.traceHeader && !TRACE_ID.test(req.traceId)) {
      throw new GuardedFetchError("header", "The trace id is not an id and was not sent");
    }
    const timeoutMs = req.timeoutMs ?? options.timeoutMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const local = new AbortController();
    const signal = AbortSignal.any([deadline, local.signal, ...(req.signal ? [req.signal] : [])]);
    const failure = (cause: unknown): GuardedFetchError => {
      if (cause instanceof GuardedFetchError) return cause;
      if (req.signal?.aborted) {
        return new GuardedFetchError("aborted", "The request was cancelled", { cause });
      }
      if (deadline.aborted) {
        return new GuardedFetchError(
          "timeout",
          `No complete response from ${host} within ${timeoutMs} ms`,
          {
            cause,
          },
        );
      }
      const code = codeOf(cause);
      if (code && TLS_CODES.test(code)) {
        return new GuardedFetchError("tls", `TLS verification failed for ${host} (${code})`, {
          code,
          cause,
        });
      }
      return new GuardedFetchError("network", `Cannot reach ${host}${code ? ` (${code})` : ""}`, {
        ...(code ? { code } : {}),
        cause,
      });
    };

    const headers: Record<string, string> = {
      accept: req.accept ?? "application/json",
      "user-agent": `rag-pipeline-inspector/${options.version ?? "0.0.0"}`,
      ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.authorization ? { authorization: options.authorization } : {}),
      ...(options.traceHeader && req.traceId !== undefined
        ? { [options.traceHeader]: req.traceId }
        : {}),
      ...options.extraHeaders,
    };

    let response: Response;
    try {
      response = await fetchImpl(target, {
        method: req.method ?? (req.body === undefined ? "GET" : "POST"),
        headers,
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        redirect: "manual",
        credentials: "omit",
        signal,
      });
    } catch (cause) {
      throw failure(cause);
    }
    if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
      local.abort();
      throw new GuardedFetchError(
        "redirect",
        `${host} answered with a redirect (HTTP ${response.status}); redirects are refused`,
        { status: response.status },
      );
    }

    async function* chunks(): AsyncGenerator<Uint8Array, void, void> {
      if (!response.body) return;
      const reader = response.body.getReader();
      let received = 0;
      try {
        for (;;) {
          let step: Awaited<ReturnType<typeof reader.read>>;
          try {
            step = await reader.read();
          } catch (cause) {
            throw failure(cause);
          }
          if (step.done) return;
          received += step.value.byteLength;
          if (received > cap) {
            local.abort();
            throw new GuardedFetchError("body_cap", `Response from ${host} exceeded ${cap} bytes`);
          }
          yield step.value;
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    }

    async function text(): Promise<string> {
      const decoder = new TextDecoder();
      let out = "";
      for await (const chunk of chunks()) out += decoder.decode(chunk, { stream: true });
      return out + decoder.decode();
    }

    async function json(): Promise<unknown> {
      const type = response.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase();
      if (type !== "application/json") {
        local.abort();
        throw new GuardedFetchError(
          "content_type",
          `Response from ${host} is not JSON (Content-Type: ${type ?? "none"})`,
          { status: response.status },
        );
      }
      const body = await text();
      try {
        return JSON.parse(body) as unknown;
      } catch (cause) {
        throw new GuardedFetchError("not_json", `Response from ${host} is not valid JSON`, {
          status: response.status,
          cause,
        });
      }
    }

    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      chunks,
      text,
      json,
    };
  }

  return {
    origin,
    host,
    insecureWarning: insecure
      ? `Using plain http to ${host}, which is not loopback (allowed by insecureHttpHosts): the request, the response and any credential are not encrypted by the inspector`
      : undefined,
    request,
  };
}

export { EndpointError };
