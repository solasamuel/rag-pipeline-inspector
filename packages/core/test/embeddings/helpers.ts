export interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: { input: string[]; model: string; input_type?: string };
}

type Responder = (req: RecordedRequest, call: number) => Response | Promise<Response>;

/** A fetch double that records requests and answers via `respond`. */
export function fakeFetch(respond: Responder) {
  const requests: RecordedRequest[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const req: RecordedRequest = {
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body)),
    };
    requests.push(req);
    if (init?.signal?.aborted) throw init.signal.reason;
    return respond(req, requests.length);
  }) as typeof fetch;
  return { fetch: impl, requests };
}

/** Responds like Voyage/OpenAI: one vector per input, returned in reverse order to test index sorting. */
export const embeddingsResponse = (dims: number) => (req: RecordedRequest) =>
  Response.json({
    data: req.body.input
      .map((_, index) => ({ index, embedding: Array.from({ length: dims }, () => index) }))
      .reverse(),
  });

export const status = (code: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message: `status ${code}` } }), { status: code, headers });
