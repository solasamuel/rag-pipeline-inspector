import { describe, expect, it } from "vitest";
import { ApiError, createApiClient } from "../src/api/client";
import { makePayload, sseText, streamEvents } from "./fixtures";

const respond =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("TC-UI-004 API client validates responses against the shared schema", () => {
  it("returns a valid payload", async () => {
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: respond(makePayload()),
      validate: true,
    });
    await expect(api.query({ query: "q", adapterId: "sample" })).resolves.toMatchObject({
      id: "payload-1",
    });
  });

  it("throws a schema error naming the missing path", async () => {
    const broken = makePayload() as unknown as { prompt: Record<string, unknown> };
    delete broken.prompt.fullPrompt;
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: respond(broken),
      validate: true,
    });
    // toThrow(regex) misreads errors under jsdom (cross-realm Error), so match the message directly.
    await expect(api.query({ query: "q", adapterId: "sample" })).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      message: expect.stringMatching(/prompt\.fullPrompt/),
    });
  });

  it("maps the server error envelope to ApiError", async () => {
    const envelope = {
      error: {
        code: "ADAPTER_NOT_FOUND",
        message: "No adapter",
        hint: "Check the id",
        requestId: "r-1",
      },
    };
    const api = createApiClient({ baseUrl: "http://x", fetch: respond(envelope, 404) });
    const error = await api.query({ query: "q", adapterId: "nope" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      code: "ADAPTER_NOT_FOUND",
      hint: "Check the id",
      requestId: "r-1",
    });
  });

  it("reports an unreachable server with a start-up hint", async () => {
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(api.getAdapters()).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      hint: expect.stringMatching(/pnpm dev/),
    });
  });

  it("posts the request as JSON", async () => {
    let seen: { url: string; body: unknown } | undefined;
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async (url, init) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) };
        return respond(makePayload())();
      },
    });
    await api.query({ query: "q", adapterId: "sample", topK: 3 });
    expect(seen).toEqual({
      url: "http://127.0.0.1:3333/query",
      body: { query: "q", adapterId: "sample", topK: 3 },
    });
  });

  it("TC-API-012 reconnects an adapter and returns its summary", async () => {
    let seen: { url: string; method: string | undefined } | undefined;
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async (url, init) => {
        seen = { url: String(url), method: init?.method };
        return respond({ adapter: { id: "acme chroma", kind: "chroma", status: "connected" } })();
      },
    });
    await expect(api.connectAdapter("acme chroma")).resolves.toMatchObject({ status: "connected" });
    expect(seen).toEqual({
      url: "http://127.0.0.1:3333/adapters/acme%20chroma/connect",
      method: "POST",
    });
  });
});

describe("TC-PRM-021 API client asks the server for an exact token count", () => {
  it("posts system, user and model to /tokens/count", async () => {
    let seen: { url: string; body: unknown } | undefined;
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async (url, init) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) };
        return respond({ inputTokens: 1342, model: "claude-sonnet-5-5" })();
      },
    });
    await expect(
      api.countTokens({ system: "s", user: "u", model: "claude-sonnet-5-5" }),
    ).resolves.toEqual({ inputTokens: 1342, model: "claude-sonnet-5-5" });
    expect(seen).toEqual({
      url: "http://127.0.0.1:3333/tokens/count",
      body: { system: "s", user: "u", model: "claude-sonnet-5-5" },
    });
  });
});

describe("TC-API-016 API client consumes /query/stream", () => {
  /** A response whose body arrives in small pieces, splitting events mid-line. */
  const chunked = (text: string, status = 200, type = "text/event-stream") => {
    const bytes = new TextEncoder().encode(text);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
          controller.close();
        },
      }),
      { status, headers: { "content-type": type } },
    );
  };

  it("reports each event in order and resolves with the final payload", async () => {
    const payload = makePayload();
    const events = streamEvents(payload, ["You have ", "30 days ", "to return an unused item."]);
    let seen: { url: string; body: unknown } | undefined;
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async (url, init) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) };
        return chunked(sseText(events));
      },
    });
    const received: string[] = [];
    await expect(
      api.queryStream!({ query: "q", adapterId: "sample" }, (e) => received.push(e.event)),
    ).resolves.toEqual(payload);
    expect(seen).toEqual({
      url: "http://127.0.0.1:3333/query/stream",
      body: { query: "q", adapterId: "sample" },
    });
    expect(received).toEqual(events.map((e) => e.event));
  });

  it("rejects with the server's error from an error event", async () => {
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async () =>
        chunked(
          sseText([
            {
              event: "error",
              data: {
                error: {
                  code: "RETRIEVAL_FAILED",
                  message: "Chroma search failed",
                  requestId: "r1",
                },
              },
            },
          ]),
        ),
    });
    const error = await api.queryStream!({ query: "q", adapterId: "sample" }, () => {}).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "RETRIEVAL_FAILED", requestId: "r1" });
  });

  it("rejects when the stream ends without a done event", async () => {
    const payload = makePayload();
    const events = streamEvents(payload, ["You have"]).slice(0, 3);
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: async () => chunked(sseText(events)),
    });
    const error = await api.queryStream!({ query: "q", adapterId: "sample" }, () => {}).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: "STREAM_INTERRUPTED" });
  });

  it("maps a JSON error response like query()", async () => {
    const api = createApiClient({
      baseUrl: "http://127.0.0.1:3333",
      fetch: respond(
        { error: { code: "VALIDATION_ERROR", message: "Invalid query request" } },
        400,
      ),
    });
    await expect(
      api.queryStream!({ query: "", adapterId: "sample" }, () => {}),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
  });
});
