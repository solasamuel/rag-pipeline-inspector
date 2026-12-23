import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import { createApiClient } from "../src/api/client";
import { fakeApi, makePayload, sseText, streamEvents } from "./fixtures";

/** A response whose body arrives in small pieces, splitting events mid-line. */
const chunked = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
};

const clientFor = (text: string) =>
  createApiClient({
    baseUrl: "http://127.0.0.1:3333",
    fetch: async () => chunked(text),
    validate: true,
  });

/** The stream of a run whose done payload breaks the schema: a score above 1. */
function invalidDoneStream() {
  const payload = makePayload();
  const events = streamEvents(payload, ["You have"]);
  const done = events.at(-1)!;
  if (done.event !== "done") throw new Error("the last event is done");
  done.data.payload.retrievedChunks[0]!.score = 2;
  return sseText(events);
}

const request = { query: "q", adapterId: "sample" };

describe("TC-API-017 an error while handling a stream event reaches the user", () => {
  it("rejects with INVALID_RESPONSE naming the schema issue when the done payload is invalid", async () => {
    const error = await clientFor(invalidDoneStream()).queryStream!(request, () => {}).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: "INVALID_RESPONSE" });
    expect((error as Error).message).toMatch(/retrievedChunks\.0\.score/);
  });

  it("shows the user INVALID_RESPONSE with the schema issue, not STREAM_INTERRUPTED", async () => {
    const { queryStream } = clientFor(invalidDoneStream());
    render(<App api={fakeApi(undefined, { queryStream })} />);
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "q{Enter}");
    expect(await screen.findByText("INVALID_RESPONSE")).toBeInTheDocument();
    expect(screen.getByText(/retrievedChunks\.0\.score/)).toBeInTheDocument();
    expect(screen.queryByText("STREAM_INTERRUPTED")).not.toBeInTheDocument();
  });

  it("rejects with INVALID_RESPONSE naming the event when a complete event is not JSON", async () => {
    const error = await clientFor("event: retrieval\ndata: {not json\n\n").queryStream!(
      request,
      () => {},
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "INVALID_RESPONSE" });
    expect((error as Error).message).toMatch(/"retrieval" event/);
  });

  it("rejects with the handler's own error when handling an event throws", async () => {
    const payload = makePayload();
    const failure = new Error("the handler failed");
    const error = await clientFor(sseText(streamEvents(payload, ["You have"]))).queryStream!(
      request,
      () => {
        throw failure;
      },
    ).catch((e: unknown) => e);
    expect(error).toBe(failure);
  });

  it("still reports a stream cut off in the middle of an event as STREAM_INTERRUPTED", async () => {
    const events = sseText(streamEvents(makePayload(), ["You have"]));
    const cut = events.slice(0, events.lastIndexOf("event: done") + 30);
    const error = await clientFor(cut).queryStream!(request, () => {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "STREAM_INTERRUPTED" });
  });
});
