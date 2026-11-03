/**
 * TD-CLAUDE-FIXTURES: Messages API responses as real SSE streams, so tests exercise the SDK's
 * own parsing, retries and error mapping without network access.
 */
export interface StreamFixture {
  deltas: string[];
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  stopReason?: "end_turn" | "max_tokens" | "stop_sequence";
}

export function claudeStreamResponse({
  deltas,
  model = "claude-sonnet-5-5",
  inputTokens = 120,
  outputTokens = 40,
  stopReason = "end_turn",
}: StreamFixture): Response {
  const events: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_fixture",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: inputTokens, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ],
    ...deltas.map((text): [string, unknown] => [
      "content_block_delta",
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    ]),
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: outputTokens },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  const body = events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "request-id": "req_fixture" },
  });
}

export function claudeErrorResponse(
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = {},
) {
  return Response.json({ type: "error", error: { type, message } }, { status, headers });
}

export interface RecordedClaudeRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Responder =
  | Response
  | ((req: RecordedClaudeRequest, signal?: AbortSignal | null) => Response | Promise<Response>);

/**
 * Builds a fresh copy of a fixture response. Clones would share a teed body: when the SDK cancels
 * a retried response's body, a teed branch only settles once every branch is cancelled, which hangs.
 */
const bodies = new WeakMap<Response, Promise<string>>();
async function fresh(response: Response): Promise<Response> {
  if (!bodies.has(response)) bodies.set(response, response.text());
  const body = await bodies.get(response)!;
  return new Response(body, { status: response.status, headers: response.headers });
}

/** A fetch that answers successive calls from `responders` (the last one repeats). */
export function claudeFixtureFetch(...responders: Responder[]) {
  const requests: RecordedClaudeRequest[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req: RecordedClaudeRequest = {
      url: String(input instanceof Request ? input.url : input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body ?? "{}")),
    };
    requests.push(req);
    const responder = responders[Math.min(requests.length, responders.length) - 1]!;
    return typeof responder === "function" ? responder(req, init?.signal) : fresh(responder);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

/** Responds only when aborted, to exercise timeouts. */
export const hangUntilAborted = (_req: RecordedClaudeRequest, signal?: AbortSignal | null) =>
  new Promise<Response>((_resolve, reject) =>
    signal?.addEventListener("abort", () => reject(signal.reason)),
  );

/** A non-streaming Messages API response whose only content is one tool call. */
export function claudeToolResponse(
  name: string,
  input: unknown,
  { model = "claude-haiku-5-5", inputTokens = 300, outputTokens = 60 } = {},
): Response {
  return Response.json(
    {
      id: "msg_fixture_tool",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "tool_use", id: "toolu_fixture", name, input }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    },
    { headers: { "request-id": "req_fixture_tool" } },
  );
}
