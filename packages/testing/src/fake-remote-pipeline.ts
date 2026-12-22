import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { SEEDED_CORPUS, referenceHealth, referenceSearch } from "./reference-pipeline";
import type { SeededCorpus } from "./reference-pipeline";

/**
 * A scripted failure (ARCHITECTURE §18.13, §18.14). `on` picks the endpoint it applies to;
 * by default every call fails.
 */
export type RemoteFault = { on?: "health" | "search" | "both" } & (
  | { kind: "status"; status: 401 | 403 | 404 | 429 | 500 | 503 }
  | { kind: "redirect"; status: 301 | 302 | 303 | 307 | 308; location: string }
  /** A JSON body of exactly `bytes` bytes; Content-Length is true, absent, or the number given. */
  | { kind: "oversized"; bytes: number; contentLength?: "none" | number }
  | { kind: "slow"; delayMs: number }
  | { kind: "non-json" }
  | { kind: "truncated-json" }
  /** Renames a member the profile relies on: fused → fusion, pipeline → stages. */
  | { kind: "schema-drift" }
  | { kind: "api-version"; version: string }
  /** Search responses without `chunks`. */
  | { kind: "missing-text" }
  /** Puts the received Authorization value in the body: an error body (500) or, with 200, a normal one. */
  | { kind: "token-echo"; status?: 200 | 500 }
);

export interface RecordedRemoteRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  /** True once the caller went away before the response was complete. */
  aborted: boolean;
}

export interface FakeRemotePipelineOptions {
  /** The bearer token the fake accepts. */
  token: string;
  corpus?: SeededCorpus;
  /** The health document's corpus kind; null leaves `corpus` out, as a personal vault would. */
  corpusKind?: string | null;
}

export interface FakeRemotePipeline {
  readonly corpus: SeededCorpus;
  /** The in-process form, injected as the adapter's fetch. Ignores the URL's origin. */
  readonly fetch: typeof fetch;
  /** Every request in arrival order, from both forms. */
  readonly requests: RecordedRemoteRequest[];
  setFault(fault: RemoteFault | undefined): void;
  setIndexVersion(version: string): void;
  /** Starts the 127.0.0.1 listener (once) and returns its base URL. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

const HEALTH = "/inspect/v1/health";
const SEARCH = "/inspect/v1/search";
const RETRY_AFTER_SECONDS = "7";

const ERROR_CODES: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  429: "rate_limited",
  500: "internal",
  503: "reindexing",
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const failure = (status: number, message: string, headers: Record<string, string> = {}) =>
  json(status, { error: { code: ERROR_CODES[status] ?? "error", message } }, headers);

const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

function oversized(bytes: number, contentLength: "none" | number | undefined): Response {
  const head = '{"pad":"';
  const tail = '"}';
  const body = new TextEncoder().encode(
    head + "a".repeat(Math.max(0, bytes - head.length - tail.length)) + tail,
  );
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (contentLength === undefined) headers["content-length"] = String(body.byteLength);
  else if (contentLength !== "none") headers["content-length"] = String(contentLength);
  if (contentLength !== "none") return new Response(body, { headers });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < body.byteLength; at += 64 * 1024) {
        controller.enqueue(body.subarray(at, at + 64 * 1024));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers });
}

/**
 * The fake remote pipeline (ARCHITECTURE §18.14): serves the jalingo-v1 wire format from the
 * reference pipeline, as an in-process fetch handler and as a loopback listener sharing one
 * handler, so both answer byte-identically.
 */
export function createFakeRemotePipeline(options: FakeRemotePipelineOptions): FakeRemotePipeline {
  const corpus = options.corpus ?? SEEDED_CORPUS;
  const requests: RecordedRemoteRequest[] = [];
  let fault: RemoteFault | undefined;
  let indexVersion = corpus.indexVersion;
  let server: Server | undefined;
  let baseUrl: string | undefined;

  const applies = (endpoint: "health" | "search") =>
    fault !== undefined && (fault.on ?? "both") !== (endpoint === "health" ? "search" : "health");

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const text = request.method === "GET" ? "" : await request.text();
    let body: unknown;
    let bodyInvalid = false;
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        bodyInvalid = true;
        body = text;
      }
    }
    const record: RecordedRemoteRequest = {
      method: request.method,
      path: url.pathname,
      headers,
      body,
      aborted: request.signal.aborted,
    };
    requests.push(record);
    request.signal.addEventListener("abort", () => {
      record.aborted = true;
    });

    const endpoint =
      request.method === "GET" && url.pathname === HEALTH
        ? "health"
        : request.method === "POST" && url.pathname === SEARCH
          ? "search"
          : undefined;
    if (!endpoint) return failure(404, `No route for ${request.method} ${url.pathname}`);
    const authorization = request.headers.get("authorization");
    if (authorization !== `Bearer ${options.token}`) {
      return failure(401, "Missing or invalid inspection token");
    }

    const active = applies(endpoint) ? fault : undefined;
    if (active?.kind === "slow") {
      await delay(active.delayMs, request.signal);
      // As a real fetch does: the caller sees the abort, not a response.
      if (request.signal.aborted) throw request.signal.reason as Error;
    }
    switch (active?.kind) {
      case "status":
        return failure(
          active.status,
          `Scripted ${active.status}`,
          active.status === 429 ? { "retry-after": RETRY_AFTER_SECONDS } : {},
        );
      case "redirect":
        return new Response(null, {
          status: active.status,
          headers: { location: active.location },
        });
      case "oversized":
        return oversized(active.bytes, active.contentLength);
      case "non-json":
        return new Response("<html><body>Bad gateway</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      case "truncated-json":
        return new Response('{"api_version":"1.1","keyword":[', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      case "token-echo":
        if ((active.status ?? 500) === 500) {
          return failure(500, `Request failed; received Authorization: ${authorization}`);
        }
        break;
      default:
        break;
    }

    let document: Record<string, unknown>;
    if (endpoint === "health") {
      const health: Record<string, unknown> = {
        ...referenceHealth(corpus),
        index_version: indexVersion,
      };
      const kind = options.corpusKind === undefined ? corpus.corpus.kind : options.corpusKind;
      if (kind === null) delete health.corpus;
      else health.corpus = { ...corpus.corpus, kind };
      document = health;
    } else {
      const request = body as { query?: unknown; budget?: unknown } | undefined;
      if (bodyInvalid || typeof request?.query !== "string") {
        return failure(400, "Expected a JSON body with a string query");
      }
      const { minBudget, maxBudget, defaultBudget } = corpus.pipeline.pack;
      const budget = request.budget ?? defaultBudget;
      if (
        !Number.isInteger(budget) ||
        (budget as number) < minBudget ||
        (budget as number) > maxBudget
      ) {
        return failure(400, `budget must be an integer from ${minBudget} to ${maxBudget}`);
      }
      document = {
        ...referenceSearch(corpus, request.query, budget as number),
        index_version: indexVersion,
      };
    }

    switch (active?.kind) {
      case "schema-drift": {
        const key = endpoint === "health" ? "pipeline" : "fused";
        const { [key]: moved, ...rest } = document;
        document = { ...rest, [endpoint === "health" ? "stages" : "fusion"]: moved };
        break;
      }
      case "api-version":
        document = { ...document, api_version: active.version };
        break;
      case "missing-text":
        if (endpoint === "search") delete document.chunks;
        break;
      case "token-echo":
        document = { ...document, debug: { authorization } };
        break;
      default:
        break;
    }
    return json(200, document);
  }

  const fakeFetch = ((input: string | URL | Request, init?: RequestInit) =>
    handle(new Request(input, init))) as typeof fetch;

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const caller = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) caller.abort();
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const response = await handle(
      new Request(new URL(req.url ?? "/", baseUrl), {
        method: req.method ?? "GET",
        headers,
        signal: caller.signal,
        ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      }),
    );
    if (caller.signal.aborted) return;
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      out[name] = value;
    });
    res.writeHead(response.status, out);
    if (response.body) {
      for await (const chunk of response.body) res.write(chunk);
    }
    res.end();
  }

  return {
    corpus,
    fetch: fakeFetch,
    requests,
    setFault(next) {
      fault = next;
    },
    setIndexVersion(version) {
      indexVersion = version;
    },
    async listen() {
      if (baseUrl) return baseUrl;
      server = createServer((req, res) => {
        serve(req, res).catch(() => res.destroy());
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return baseUrl;
    },
    async close() {
      if (!server) return;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
      baseUrl = undefined;
    },
  };
}
