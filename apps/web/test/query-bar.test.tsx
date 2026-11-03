import { DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "@rpi/shared";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { ApiError } from "../src/api/client";
import type { ApiClient } from "../src/api/client";
import { fakeApi, makePayload } from "./fixtures";

const renderApp = (api: ApiClient) => {
  render(<App api={api} />);
  return userEvent.setup();
};

describe("TC-UI-005 query bar populates adapters and enforces run rules", () => {
  it("disables errored adapters, requires a query and submits with Cmd+Enter", async () => {
    const query = vi.fn<ApiClient["query"]>(async () => makePayload());
    const user = renderApp(fakeApi(query));

    const adapter = await screen.findByRole("combobox", { name: /adapter/i });
    await waitFor(() => expect(screen.getByRole("option", { name: /acme-chroma/ })).toBeDisabled());
    expect(screen.getByRole("option", { name: /acme-chroma/ })).toHaveAttribute(
      "title",
      expect.stringMatching(/not available/),
    );
    expect(adapter).toHaveValue("sample");

    const run = screen.getByRole("button", { name: /^run$/i });
    expect(run).toBeDisabled();

    await user.type(screen.getByRole("textbox", { name: /query/i }), "How long do refunds take?");
    expect(run).toBeEnabled();
    await user.clear(screen.getByRole("spinbutton", { name: /top k/i }));
    await user.type(screen.getByRole("spinbutton", { name: /top k/i }), "3");
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect(query.mock.calls[0]![0]).toEqual({
      query: "How long do refunds take?",
      adapterId: "sample",
      topK: 3,
      threshold: 0.7,
      // The template editor and ordering picker feed every run.
      systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunkOrdering: "score",
    });
  });

  it("submits on Enter from the query box", async () => {
    const query = vi.fn(async () => makePayload());
    const user = renderApp(fakeApi(query));
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refund window{Enter}");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  });
});

describe("TC-UI-006 a new run aborts the previous one; stale responses are ignored", () => {
  it("shows only the latest run's payload", async () => {
    const signals: AbortSignal[] = [];
    let resolveFirst: (p: ReturnType<typeof makePayload>) => void = () => {};
    const query = vi.fn((_req, signal?: AbortSignal) => {
      signals.push(signal!);
      if (signals.length === 1)
        return new Promise<ReturnType<typeof makePayload>>((r) => (resolveFirst = r));
      return Promise.resolve(makePayload({ query: "second query", id: "second" }));
    });
    const user = renderApp(fakeApi(query as ApiClient["query"]));
    const box = await screen.findByRole("textbox", { name: /query/i });
    await user.type(box, "first{Enter}");
    await user.clear(box);
    await user.type(box, "second{Enter}");

    await screen.findByText("second query");
    expect(signals[0]!.aborted).toBe(true);
    resolveFirst(makePayload({ query: "first query", id: "first" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText("first query")).not.toBeInTheDocument();
  });

  it("can cancel a running query", async () => {
    let seen: AbortSignal | undefined;
    const query = vi.fn((_req, signal?: AbortSignal) => {
      seen = signal;
      return new Promise<never>(() => {});
    });
    const user = renderApp(fakeApi(query as ApiClient["query"]));
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "slow{Enter}");
    await user.click(await screen.findByRole("button", { name: /cancel/i }));
    expect(seen?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: /^run$/i })).toBeEnabled();
  });
});

describe("TC-UI-007 server errors are shown with code, hint and request id", () => {
  it("keeps the previous payload visible beneath the error", async () => {
    let call = 0;
    const query = vi.fn(async () => {
      call++;
      if (call === 1) return makePayload();
      throw new ApiError({
        status: 502,
        code: "ADAPTER_CONNECT_FAILED",
        message: "Chroma unreachable",
        hint: "Is Chroma running?",
        requestId: "req-42",
      });
    });
    const user = renderApp(fakeApi(query));
    const box = await screen.findByRole("textbox", { name: /query/i });
    await user.type(box, "first{Enter}");
    await screen.findByText("You have 30 days to return an unused item.");
    await user.type(box, " again{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("ADAPTER_CONNECT_FAILED");
    expect(alert).toHaveTextContent("Chroma unreachable");
    expect(alert).toHaveTextContent("Is Chroma running?");
    expect(alert).toHaveTextContent("req-42");
    expect(screen.getByText("You have 30 days to return an unused item.")).toBeInTheDocument();
  });
});
