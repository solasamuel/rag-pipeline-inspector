export interface RecordedExchange {
  request: { url: string; body: unknown };
  response: { status: number; body: string };
}

/**
 * Wraps a fetch to capture request/response bodies for fixtures (TK-07.01.02).
 * Headers are deliberately not recorded, so API keys never reach fixture files.
 */
export function createRecordingFetch(
  inner: typeof globalThis.fetch,
  sink: (exchange: RecordedExchange) => void,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    const body = await response.clone().text();
    sink({
      request: {
        url: input instanceof Request ? input.url : String(input),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      },
      response: { status: response.status, body },
    });
    return response;
  };
}
