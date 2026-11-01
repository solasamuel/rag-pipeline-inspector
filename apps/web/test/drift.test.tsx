import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { TokenBreakdown } from "../src/components/TokenBreakdown";
import { chunksWithScores, fakeApi, makePayload } from "./fixtures";

const promptPanel = () => screen.getByRole("region", { name: /injected prompt/i });
const responsePanel = () => screen.getByRole("region", { name: /^response$/i });
const setSlider = (value: number) =>
  fireEvent.change(screen.getByRole("slider", { name: /threshold/i }), {
    target: { value: String(value) },
  });

async function runOnce(query = vi.fn<ApiClient["query"]>()) {
  query.mockImplementation(async (request) =>
    makePayload(
      {
        request: {
          ...makePayload().request,
          threshold: request.threshold ?? 0.7,
        },
      },
      chunksWithScores([0.92, 0.81, 0.74, 0.66, 0.4]),
    ),
  );
  render(<App api={fakeApi(query)} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
  await screen.findByRole("slider", { name: /threshold/i });
  return { user, query };
}

describe("TC-PRM-010 TokenBreakdown shows estimate, actual and context gauge warning", () => {
  const breakdown = { system: 300, chunks: 800, query: 100 };

  it("shows the estimate with the actual input tokens and their delta", () => {
    render(
      <TokenBreakdown
        estimate={1200}
        breakdown={breakdown}
        chunks={[
          { chunkId: "a", tokenEstimate: 500 },
          { chunkId: "b", tokenEstimate: 300 },
        ]}
        model="claude-sonnet-5-5"
        actualInputTokens={1350}
      />,
    );
    const summary = screen.getByLabelText("Token breakdown");
    expect(summary).toHaveTextContent("≈1,200 tokens");
    expect(summary).toHaveTextContent("system ≈300 · chunks ≈800 · query ≈100");
    expect(summary).toHaveTextContent("actual 1,350 (+12.5%)");
    expect(screen.getByText("a ≈500")).toBeInTheDocument();
    const gauge = screen.getByRole("meter", { name: /context window/i });
    expect(gauge).toHaveAttribute("aria-valuemax", "1000000");
    expect(gauge).not.toHaveAttribute("data-warning");
  });

  it("warns above 80% of the model's context window", () => {
    render(
      <TokenBreakdown
        estimate={170_000}
        breakdown={{ system: 100, chunks: 169_800, query: 100 }}
        chunks={[]}
        model="claude-haiku-4-5"
      />,
    );
    const gauge = screen.getByRole("meter", { name: /context window/i });
    expect(gauge).toHaveAttribute("data-warning", "true");
    expect(screen.getByText(/85% of the 200,000-token context window/)).toBeInTheDocument();
    expect(screen.getByLabelText("Token breakdown")).not.toHaveTextContent("actual");
  });
});

describe("TC-PRM-018 drift banner and stale indicator rendering", () => {
  it("appears once the threshold moves and names the reason", async () => {
    await runOnce();
    expect(within(promptPanel()).queryByRole("status")).not.toBeInTheDocument();
    expect(within(responsePanel()).queryByText(/previous settings/i)).not.toBeInTheDocument();

    setSlider(0.6);
    const banner = within(promptPanel()).getByRole("status");
    expect(banner).toHaveTextContent(/preview.*not what was sent/i);
    expect(banner).toHaveTextContent("threshold 0.60 (ran with 0.70)");
    expect(
      within(responsePanel()).getByText("Response generated with previous settings"),
    ).toBeInTheDocument();
    expect(responsePanel()).toHaveAttribute("data-stale", "true");
    // The actual-token delta compares against the executed prompt, so it is hidden while drifted.
    expect(within(promptPanel()).getByLabelText("Token breakdown")).not.toHaveTextContent("actual");
  });
});

describe("TC-PRM-019 drift banner actions revert and re-run", () => {
  it("reverts to the executed threshold", async () => {
    const { user } = await runOnce();
    setSlider(0.6);
    await user.click(within(promptPanel()).getByRole("button", { name: "Revert to executed" }));
    expect(screen.getByRole("slider", { name: /threshold/i })).toHaveValue("0.7");
    expect(within(promptPanel()).queryByRole("status")).not.toBeInTheDocument();
  });

  it("re-runs the inspected query with the current settings", async () => {
    const { user, query } = await runOnce();
    setSlider(0.6);
    await user.click(
      within(promptPanel()).getByRole("button", { name: "Re-run with these settings" }),
    );
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1]![0]).toMatchObject({
      query: "How long do I have to return an item?",
      adapterId: "sample",
      topK: 5,
      threshold: 0.6,
      chunkOrdering: "score",
    });
    await waitFor(() =>
      expect(within(promptPanel()).queryByRole("status")).not.toBeInTheDocument(),
    );
    expect(responsePanel()).not.toHaveAttribute("data-stale");
  });
});
