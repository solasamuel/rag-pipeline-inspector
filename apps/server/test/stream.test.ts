import { ClaudeClient } from "@rpi/core";
import {
  InspectionPayloadSchema,
  createSseParser,
  emptyStreamProgress,
  payloadFromProgress,
  reduceStream,
} from "@rpi/shared";
import type { InspectionPayload, InspectionStreamEvent } from "@rpi/shared";
import { claudeFixtureFetch, claudeStreamResponse } from "@rpi/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { captureLogs, postJson, readJson, testApp } from "./helpers";

const QUERY = {
  query: "How many days do I have to return an item for a refund?",
  adapterId: "sample",
};

async function readEvents(res: Response): Promise<InspectionStreamEvent[]> {
  const events: InspectionStreamEvent[] = [];
  const parser = createSseParser(({ event, data }) =>
    events.push({ event, data: JSON.parse(data) } as InspectionStreamEvent),
  );
  parser.push(await res.text());
  parser.end();
  return events;
}

/** Payload fields that legitimately differ between two runs of the same request. */
function stable(payload: InspectionPayload) {
  const { id: _id, createdAt: _createdAt, ...rest } = payload;
  const {
    searchDurationMs: _s,
    generationDurationMs: _g,
    attributionDurationMs: _a,
    ...metadata
  } = rest.metadata;
  return { ...rest, metadata };
}

describe("TC-API-014 POST /query/stream emits events in the documented order", () => {
  it("streams retrieval, prompt, deltas, generation_done, attribution and done", async () => {
    const { app } = testApp();
    const res = await app.request("/query/stream", postJson(QUERY));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const events = await readEvents(res);

    const names = events.map((e) => e.event);
    expect(names.filter((name, i) => name !== "delta" || names[i - 1] !== "delta")).toEqual([
      "retrieval",
      "prompt",
      "delta",
      "generation_done",
      "attribution",
      "done",
    ]);
    expect(names.filter((name) => name === "delta").length).toBeGreaterThan(1);

    const done = events.at(-1)!;
    if (done.event !== "done") throw new Error("expected done last");
    const payload = InspectionPayloadSchema.parse(done.data.payload);
    const text = events.flatMap((e) => (e.event === "delta" ? [e.data.text] : [])).join("");
    expect(text).toBe(payload.response.text);
    expect(payload.response.attribution.length).toBeGreaterThan(0);

    // The events alone are enough to rebuild the final payload.
    const progress = events.slice(0, -1).reduce(reduceStream, emptyStreamProgress());
    expect(payloadFromProgress(progress)).toEqual(payload);
  });

  it("produces the same payload as POST /query, apart from id, createdAt and timings", async () => {
    const { app } = testApp();
    const events = await readEvents(await app.request("/query/stream", postJson(QUERY)));
    const done = events.at(-1)!;
    if (done.event !== "done") throw new Error("expected done last");
    const reference = (await readJson(
      await app.request("/query", postJson(QUERY)),
    )) as InspectionPayload;
    expect(stable(done.data.payload)).toEqual(stable(reference));
  });

  it("answers an invalid request with a JSON 400 before streaming", async () => {
    const { app } = testApp();
    const res = await app.request("/query/stream", postJson({ query: "" }));
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("sends a failure after the stream opens as an error event, then closes", async () => {
    const { app } = testApp();
    const res = await app.request("/query/stream", postJson({ ...QUERY, adapterId: "nope" }));
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events).toEqual([
      {
        event: "error",
        data: {
          error: expect.objectContaining({
            code: "ADAPTER_NOT_FOUND",
            requestId: res.headers.get("x-request-id"),
          }),
        },
      },
    ]);
  });
});

describe("TC-API-015 client abort cancels the upstream Claude stream", () => {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  afterEach(() => {
    process.off("unhandledRejection", onRejection);
  });

  it("aborts the Claude request after the first delta without unhandled rejections", async () => {
    process.on("unhandledRejection", onRejection);
    // A Claude stream that sends one delta and then waits until it is aborted.
    const full = await claudeStreamResponse({ deltas: ["Hello "] }).text();
    const head = full.slice(0, full.indexOf("event: content_block_stop"));
    let upstreamAborted!: () => void;
    const aborted = new Promise<void>((resolve) => (upstreamAborted = resolve));
    const transport = claudeFixtureFetch((_req, signal) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(head));
          signal?.addEventListener("abort", () => {
            upstreamAborted();
            controller.error(signal.reason);
          });
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });

    const logs = captureLogs();
    const { config, runtime } = testApp();
    const claude = new ClaudeClient({ apiKey: "k", fetch: transport.fetch, maxRetries: 0 });
    const app = createApp({ config, ...runtime, claude, logger: logs.logger });

    const client = new AbortController();
    const res = await app.request(
      new Request("http://localhost/query/stream", {
        ...postJson(QUERY),
        signal: client.signal,
      }),
    );
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("event: delta")) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended early: ${seen}`);
      seen += decoder.decode(value, { stream: true });
    }
    client.abort();
    await reader.cancel().catch(() => {});

    await expect(
      Promise.race([
        aborted.then(() => "aborted"),
        new Promise((resolve) => setTimeout(() => resolve("still streaming"), 2000)),
      ]),
    ).resolves.toBe("aborted");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rejections).toEqual([]);
    // pino level 50 is error.
    expect(logs.entries().filter((entry) => Number(entry.level) >= 50)).toEqual([]);
  });
});
