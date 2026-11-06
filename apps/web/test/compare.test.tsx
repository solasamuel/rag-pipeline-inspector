import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload, QueryRequest } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { chunksWithScores, fakeApi, makePayload } from "./fixtures";

/** Scores 0.9, 0.8, 0.6: two accepted at 0.7, three at 0.5. */
const resultFor = (request: QueryRequest): InspectionPayload => {
  const threshold = request.threshold ?? 0.7;
  const retrieved = chunksWithScores([0.9, 0.8, 0.6]).map((c) => ({
    ...c,
    rejected: c.score < threshold,
  }));
  return makePayload(
    {
      id: `run-${threshold}`,
      query: request.query,
      request: { ...makePayload().request, threshold },
      response: {
        ...makePayload().response,
        text: `Answer at threshold ${threshold}.`,
      },
    },
    retrieved,
  );
};

describe("TC-HIS-005 compare view runs both sides and highlights differences", () => {
  it("runs both configurations in parallel and diffs the accepted chunks", async () => {
    const pending: (() => void)[] = [];
    const query = vi.fn<ApiClient["query"]>(
      (request) => new Promise((resolve) => pending.push(() => resolve(resultFor(request)))),
    );
    const user = userEvent.setup();
    render(<App api={fakeApi(query)} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds");
    await user.click(screen.getByRole("button", { name: "Compare" }));

    const compare = screen.getByRole("region", { name: "Compare" });
    expect(within(compare).getByRole("textbox", { name: "Compare query" })).toHaveValue("refunds");
    const left = within(compare).getByRole("group", { name: "Left" });
    const right = within(compare).getByRole("group", { name: "Right" });
    expect(within(left).getByRole("spinbutton", { name: "Threshold" })).toHaveValue(0.7);
    await user.clear(within(right).getByRole("spinbutton", { name: "Threshold" }));
    await user.type(within(right).getByRole("spinbutton", { name: "Threshold" }), "0.5");

    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    // Both requests are in flight before either answers.
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.map(([r]) => r.threshold)).toEqual([0.7, 0.5]);
    expect(query.mock.calls.map(([r]) => r.query)).toEqual(["refunds", "refunds"]);
    pending.forEach((answer) => answer());

    const overlap = await within(compare).findByRole("status", { name: "Overlap" });
    expect(overlap).toHaveTextContent("2 chunks in both · 0 only left · 1 only right");

    const rightResult = within(compare).getByRole("region", { name: "Right result" });
    const rightChunks = within(rightResult).getAllByRole("listitem", { name: /^Chunk / });
    expect(rightChunks).toHaveLength(3);
    expect(rightChunks[2]).toHaveAttribute("data-only", "true");
    expect(rightChunks[2]).toHaveTextContent("only here");
    expect(rightChunks[0]).not.toHaveAttribute("data-only");

    const leftResult = within(compare).getByRole("region", { name: "Left result" });
    expect(within(leftResult).getAllByRole("listitem", { name: /^Chunk / })).toHaveLength(2);
    for (const side of [leftResult, rightResult]) {
      expect(within(side).getByRole("list", { name: "Score distribution" })).toBeInTheDocument();
    }
    expect(leftResult).toHaveTextContent("Answer at threshold 0.7.");
    expect(rightResult).toHaveTextContent("Answer at threshold 0.5.");
  });

  it("shows one side's error without hiding the other side", async () => {
    const query = vi.fn<ApiClient["query"]>(async (request) => {
      if (request.adapterId === "acme-chroma") throw new Error("Cannot reach Chroma");
      return resultFor(request);
    });
    const user = userEvent.setup();
    render(<App api={fakeApi(query)} />);
    await user.click(await screen.findByRole("button", { name: "Compare" }));
    const compare = screen.getByRole("region", { name: "Compare" });
    await user.type(within(compare).getByRole("textbox", { name: "Compare query" }), "refunds");
    await user.selectOptions(
      within(within(compare).getByRole("group", { name: "Right" })).getByRole("combobox", {
        name: "Adapter",
      }),
      "acme-chroma",
    );
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    const rightResult = await within(compare).findByRole("region", { name: "Right result" });
    expect(await within(rightResult).findByRole("alert")).toHaveTextContent("Cannot reach Chroma");
    await waitFor(() =>
      expect(within(compare).getByRole("region", { name: "Left result" })).toHaveTextContent(
        "Answer at threshold 0.7.",
      ),
    );
    expect(within(compare).queryByRole("status", { name: "Overlap" })).not.toBeInTheDocument();
  });

  it("returns to the inspector", async () => {
    const user = userEvent.setup();
    render(<App api={fakeApi()} />);
    await user.click(await screen.findByRole("button", { name: "Compare" }));
    await user.click(screen.getByRole("button", { name: "Close compare" }));
    expect(screen.queryByRole("region", { name: "Compare" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: /retrieved chunks/i })).toBeInTheDocument();
  });
});
