import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload, InspectionStreamEvent } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { fakeApi, makePayload, streamEvents } from "./fixtures";

const region = (name: RegExp) => screen.getByRole("region", { name });

/** A queryStream the test drives one event at a time. */
function controlledStream() {
  let onEvent: ((event: InspectionStreamEvent) => void) | undefined;
  let finish: ((payload: InspectionPayload) => void) | undefined;
  const queryStream: NonNullable<ApiClient["queryStream"]> = (_request, handler) => {
    onEvent = handler;
    return new Promise((resolve) => (finish = resolve));
  };
  return {
    queryStream,
    emit: (event: InspectionStreamEvent) => act(() => onEvent!(event)),
    finish: (payload: InspectionPayload) => act(() => finish!(payload)),
  };
}

describe("TC-API-016 panels render progressively from the stream", () => {
  it("shows chunks and prompt before generation ends, then grows the response", async () => {
    const payload = makePayload();
    const [retrieval, prompt, d1, d2, d3, generationDone, attribution, done] = streamEvents(
      payload,
      ["You have ", "30 days ", "to return an unused item."],
    );
    const stream = controlledStream();
    const user = userEvent.setup();
    render(<App api={fakeApi(undefined, { queryStream: stream.queryStream })} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");

    stream.emit(retrieval!);
    stream.emit(prompt!);
    expect(within(region(/retrieved chunks/i)).getAllByRole("article")).toHaveLength(2);
    expect(within(region(/injected prompt/i)).getByTestId("full-prompt")).toBeInTheDocument();
    const response = region(/^response$/i);
    expect(response).toHaveAttribute("aria-busy", "true");
    expect(within(response).getByText("Generating…")).toBeInTheDocument();

    stream.emit(d1!);
    expect(within(response).getByTestId("response-text")).toHaveTextContent(/^You have$/);
    stream.emit(d2!);
    expect(within(response).getByTestId("response-text")).toHaveTextContent(/^You have 30 days$/);
    stream.emit(d3!);
    stream.emit(generationDone!);
    stream.emit(attribution!);
    expect(response).toHaveAttribute("aria-busy", "true");

    stream.emit(done!);
    stream.finish(payload);
    await waitFor(() => expect(response).toHaveAttribute("aria-busy", "false"));
    expect(within(response).getByTestId("response-text")).toHaveTextContent(
      "You have 30 days to return an unused item.",
    );
  });

  it("falls back to the single-response endpoint when streaming is unavailable", async () => {
    const user = userEvent.setup();
    render(<App api={fakeApi()} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
    expect(await within(region(/^response$/i)).findByTestId("response-text")).toHaveTextContent(
      "You have 30 days to return an unused item.",
    );
  });
});
