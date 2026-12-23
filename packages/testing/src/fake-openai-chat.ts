import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** What the fake answers a chat completion with (TD-OPENAI-FIXTURES). */
export interface ChatScript {
  /** Content fragments, one per chunk. Default: ["Dome flats are taken at dusk."]. */
  deltas?: string[];
  /** Default "stop". */
  finishReason?: string | null;
  /** Token counts on the final chunk; null leaves usage out. Default: counted by the fake's tokeniser. */
  usage?: { prompt: number; completion: number } | null;
  /** llama-server's non-standard timings object on the final chunk; absent by default. */
  timings?: Record<string, number> | null;
  /** The JSON a non-streaming (json_schema) request answers with. Default `{ "attributions": [] }`. */
  structured?: unknown;
  /** Raw content for a non-streaming answer, for malformed output; wins over `structured`. */
  structuredText?: string;
}

/** A scripted failure for /v1/chat/completions (ARCHITECTURE §19.7). */
export type OpenAiChatFault =
  | { kind: "status"; status: 400 | 401 | 404 | 429 | 500 | 503; body?: string }
  | { kind: "redirect"; location: string }
  /** Never answers; ends when the caller aborts. */
  | { kind: "hang" }
  /** As fetch does when nothing listens: TypeError("fetch failed") with cause ECONNREFUSED. */
  | { kind: "refused" };

export interface RecordedChatRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  aborted: boolean;
}

export interface FakeOpenAiChatOptions {
  script?: ChatScript;
  /** /props n_ctx; null answers /props with 404. Default 4096. */
  nCtx?: number | null;
  /** false answers /tokenize with 404. Default true. */
  tokenize?: boolean;
  /** Split the SSE body into pieces of this many bytes, to test parsers across boundaries. */
  chunkBytes?: number;
}

export interface FakeOpenAiChat {
  /** The in-process form; ignores the URL's origin. */
  readonly fetch: typeof fetch;
  readonly requests: RecordedChatRequest[];
  setScript(script: ChatScript): void;
  setFault(fault: OpenAiChatFault | undefined): void;
  /** Starts the 127.0.0.1 listener (once) and returns its base URL, without /v1. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

const RETRY_AFTER_SECONDS = "5";
const DEFAULT_DELTAS = ["Dome flats are taken at dusk."];

/** The fake's tokeniser: one token per whitespace-separated word, with stable ids. */
export function fakeTokenise(text: string): number[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      let hash = 7;
      for (const ch of word) hash = (hash * 31 + ch.codePointAt(0)!) % 32_000;
      return hash;
    });
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const notFound = (path: string) =>
  json(404, { error: { code: 404, message: `File Not Found: ${path}`, type: "not_found_error" } });

type ChatBody = {
  model?: string;
  messages?: { role: string; content: string }[];
  stream?: boolean;
};

function promptText(body: ChatBody): string {
  return (body.messages ?? []).map((m) => m.content).join("\n");
}

/**
 * A fake OpenAI-compatible server shaped like llama-server (ARCHITECTURE §19.7): chat completions
 * with SSE, usage and optional timings, JSON-schema answers, /tokenize and /props, and scripted
 * faults. In process and on a 127.0.0.1 listener, sharing one handler.
 */
export function createFakeOpenAiChat(options: FakeOpenAiChatOptions = {}): FakeOpenAiChat {
  const requests: RecordedChatRequest[] = [];
  let script: ChatScript = options.script ?? {};
  let fault: OpenAiChatFault | undefined;
  let server: Server | undefined;
  let baseUrl: string | undefined;
  const nCtx = options.nCtx === undefined ? 4096 : options.nCtx;

  function chunk(model: string, choice: Record<string, unknown>, extra = {}) {
    return {
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 0,
      model,
      choices: [{ index: 0, ...choice }],
      ...extra,
    };
  }

  function usageOf(body: ChatBody, completion: string) {
    if (script.usage === null) return undefined;
    const prompt = script.usage?.prompt ?? fakeTokenise(promptText(body)).length;
    const done = script.usage?.completion ?? fakeTokenise(completion).length;
    return { prompt_tokens: prompt, completion_tokens: done, total_tokens: prompt + done };
  }

  function streamed(body: ChatBody): Response {
    const model = body.model ?? "fake";
    const deltas = script.deltas ?? DEFAULT_DELTAS;
    const usage = usageOf(body, deltas.join(""));
    const events = [
      chunk(model, { delta: { role: "assistant", content: "" }, finish_reason: null }),
      ...deltas.map((content) => chunk(model, { delta: { content }, finish_reason: null })),
      chunk(
        model,
        {
          delta: {},
          finish_reason: script.finishReason === undefined ? "stop" : script.finishReason,
        },
        {
          ...(usage ? { usage } : {}),
          ...(script.timings ? { timings: script.timings } : {}),
        },
      ),
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`);
    events.push("data: [DONE]\n\n");
    const bytes = new TextEncoder().encode(events.join(""));
    const size = options.chunkBytes;
    const pieces: Uint8Array[] = [];
    if (size) {
      for (let at = 0; at < bytes.byteLength; at += size)
        pieces.push(bytes.subarray(at, at + size));
    } else {
      for (const event of events) pieces.push(new TextEncoder().encode(event));
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(piece);
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }

  function completed(body: ChatBody): Response {
    const content =
      script.structuredText ?? JSON.stringify(script.structured ?? { attributions: [] });
    const usage = usageOf(body, content);
    return json(200, {
      id: "chatcmpl-fake",
      object: "chat.completion",
      created: 0,
      model: body.model ?? "fake",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: script.finishReason === undefined ? "stop" : script.finishReason,
        },
      ],
      ...(usage ? { usage } : {}),
      ...(script.timings ? { timings: script.timings } : {}),
    });
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const text = request.method === "GET" ? "" : await request.text();
    let body: unknown = undefined;
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const record: RecordedChatRequest = {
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

    if (request.method === "GET" && url.pathname === "/props") {
      if (nCtx === null) return notFound(url.pathname);
      return json(200, { default_generation_settings: { n_ctx: nCtx }, total_slots: 1 });
    }
    if (request.method === "POST" && url.pathname === "/tokenize") {
      if (options.tokenize === false) return notFound(url.pathname);
      const content = (body as { content?: unknown } | undefined)?.content;
      if (typeof content !== "string") return json(400, { error: { message: "content required" } });
      return json(200, { tokens: fakeTokenise(content) });
    }
    if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") {
      return notFound(url.pathname);
    }

    switch (fault?.kind) {
      case "status":
        return fault.body !== undefined
          ? new Response(fault.body, {
              status: fault.status,
              headers: {
                "content-type": "text/plain",
                ...(fault.status === 429 ? { "retry-after": RETRY_AFTER_SECONDS } : {}),
              },
            })
          : json(
              fault.status,
              { error: { code: fault.status, message: `Scripted ${fault.status}` } },
              fault.status === 429 ? { "retry-after": RETRY_AFTER_SECONDS } : {},
            );
      case "redirect":
        return new Response(null, { status: 302, headers: { location: fault.location } });
      case "hang":
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve());
        });
        throw request.signal.reason as Error;
      default:
        break;
    }

    const chat = (body ?? {}) as ChatBody;
    if (!Array.isArray(chat.messages)) {
      return json(400, { error: { message: "messages is required" } });
    }
    return chat.stream === true ? streamed(chat) : completed(chat);
  }

  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (fault?.kind === "refused") {
      const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:7070"), {
        code: "ECONNREFUSED",
      });
      throw new TypeError("fetch failed", { cause });
    }
    return handle(new Request(input, init));
  }) as typeof fetch;

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const piece of req) chunks.push(piece as Buffer);
    const caller = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) caller.abort();
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    let response: Response;
    try {
      response = await handle(
        new Request(new URL(req.url ?? "/", baseUrl), {
          method: req.method ?? "GET",
          headers,
          signal: caller.signal,
          ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
        }),
      );
    } catch {
      res.destroy();
      return;
    }
    if (caller.signal.aborted) return;
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      out[name] = value;
    });
    res.writeHead(response.status, out);
    if (response.body) {
      for await (const piece of response.body) res.write(piece);
    }
    res.end();
  }

  return {
    fetch: fakeFetch,
    requests,
    setScript(next) {
      script = next;
    },
    setFault(next) {
      fault = next;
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
