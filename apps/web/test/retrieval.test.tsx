import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildHistogram, buildPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { ChunksPanel } from "../src/components/ChunksPanel";
import { ScoreHistogram } from "../src/components/ScoreHistogram";
import { chunksWithScores, fakeApi, makePayload } from "./fixtures";

const SCORES = [0.92, 0.81, 0.74, 0.66, 0.4];

/** Renders the app, runs one query that returns `scores`, and resolves once panels show it. */
async function runWithScores(scores = SCORES) {
  const payload = makePayload({}, chunksWithScores(scores));
  payload.metadata.scoreHistogram = buildHistogram(payload.retrievedChunks.map((c) => c.score));
  const query = vi.fn<ApiClient["query"]>(async () => payload);
  const api = fakeApi(query);
  const getAdapters = vi.spyOn(api, "getAdapters");
  const getDefaults = vi.spyOn(api, "getDefaults");
  render(<App api={api} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "q{Enter}");
  await screen.findByRole("slider", { name: /threshold/i });
  const network = () =>
    query.mock.calls.length + getAdapters.mock.calls.length + getDefaults.mock.calls.length;
  return { user, payload, query, network };
}

const chunksPanel = () => screen.getByRole("region", { name: /retrieved chunks/i });
const acceptedIds = () =>
  within(chunksPanel())
    .queryAllByRole("article")
    .map((a) => a.getAttribute("data-chunk-id"));
const slider = () => screen.getByRole("slider", { name: /threshold/i });
const setSlider = (value: number) =>
  fireEvent.change(slider(), { target: { value: String(value) } });

describe("TC-RET-006 ScoreHistogram renders threshold marker and accessible bars", () => {
  const histogram = [0, 1, 0, 0, 2, 0, 3, 1, 0, 1];

  it("labels each bucket and marks the threshold", () => {
    const { rerender } = render(<ScoreHistogram histogram={histogram} threshold={0.7} />);
    const bars = screen.getAllByRole("listitem");
    expect(bars).toHaveLength(10);
    expect(bars[6]).toHaveAccessibleName("0.6–0.7: 3 chunks");
    expect(bars[7]).toHaveAccessibleName("0.7–0.8: 1 chunk");
    expect(bars[0]).toHaveAccessibleName("0.0–0.1: 0 chunks");
    expect(bars[9]).toHaveAccessibleName("0.9–1.0: 1 chunk");
    expect(screen.getByTestId("threshold-marker")).toHaveAttribute("x1", "70");
    expect(bars.map((b) => b.getAttribute("data-state"))).toEqual([
      ...Array(7).fill("rejected"),
      ...Array(3).fill("accepted"),
    ]);

    rerender(<ScoreHistogram histogram={histogram} threshold={0.4} />);
    expect(screen.getByTestId("threshold-marker")).toHaveAttribute("x1", "40");
    expect(screen.getAllByRole("listitem")[4]).toHaveAttribute("data-state", "accepted");
  });
});

describe("TC-RET-008 slider change re-partitions chunks without network", () => {
  it("moves chunks between accepted and rejected client-side", async () => {
    const { network } = await runWithScores();
    const before = network();
    expect(acceptedIds()).toEqual(["c0", "c1", "c2"]);
    expect(slider()).toHaveValue("0.7");

    setSlider(0.6);
    expect(acceptedIds()).toEqual(["c0", "c1", "c2", "c3"]);
    setSlider(0.85);
    expect(acceptedIds()).toEqual(["c0"]);
    expect(network()).toBe(before);
  });

  it("keeps the query bar threshold in step with the slider", async () => {
    await runWithScores();
    setSlider(0.6);
    expect(screen.getByRole("spinbutton", { name: "Threshold" })).toHaveValue(0.6);
  });
});

describe("TC-RET-009 slider updates prompt preview and token counts", () => {
  it("injects the newly accepted chunk and grows the chunks estimate", async () => {
    await runWithScores();
    const prompt = screen.getByTestId("full-prompt");
    expect(prompt.querySelector('[data-chunk-id="c3"]')).toBeNull();

    setSlider(0.6);
    expect(prompt.querySelector('[data-chunk-id="c3"]')).toHaveTextContent("Chunk 3 text");
    const expected = buildPrompt({
      template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunks: chunksWithScores(SCORES)
        .slice(0, 4)
        .map((c) => ({ ...c, rejected: false })),
      query: "How long do I have to return an item?",
    });
    expect(screen.getByLabelText("Token breakdown")).toHaveTextContent(
      `chunks ≈${expected.tokenBreakdown.chunks.toLocaleString("en-GB")}`,
    );
  });
});

describe("TC-RET-010 slider keyboard operation and accessibility", () => {
  it("steps 0.05, 0.1 with Shift, and jumps with Home/End", async () => {
    const { user } = await runWithScores();
    slider().focus();
    await user.keyboard("{ArrowRight}");
    expect(slider()).toHaveValue("0.75");
    expect(slider()).toHaveAttribute("aria-valuetext", "Threshold 0.75, 2 chunks included");
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(slider()).toHaveValue("0.85");
    await user.keyboard("{ArrowLeft}");
    expect(slider()).toHaveValue("0.8");
    await user.keyboard("{Home}");
    expect(slider()).toHaveValue("0");
    expect(slider()).toHaveAttribute("aria-valuetext", "Threshold 0.00, 5 chunks included");
    await user.keyboard("{End}");
    expect(slider()).toHaveValue("1");
    expect(slider()).toHaveAttribute("aria-valuetext", "Threshold 1.00, 0 chunks included");
  });
});

describe("TC-RET-011 candidate pool exhausted hint", () => {
  it("explains that more chunks need a re-run once every candidate is included", async () => {
    await runWithScores([0.92, 0.81, 0.74]);
    expect(screen.queryByText(/every candidate the store returned/i)).not.toBeInTheDocument();
    setSlider(0);
    expect(
      within(chunksPanel()).getByText(/every candidate the store returned/i),
    ).toHaveTextContent(/re-run with a higher top k/i);
  });

  it("says when Top K, not the threshold, is hiding chunks", async () => {
    await runWithScores([0.92, 0.81, 0.74, 0.66, 0.6, 0.55, 0.5]);
    setSlider(0.5);
    expect(
      within(chunksPanel()).getByText(/2 more above the threshold.*top k/i),
    ).toBeInTheDocument();
  });
});

describe("TC-RET-013 rejected section collapsed with count and expandable", () => {
  it("shows count, expands to details and updates with the slider", async () => {
    const { user } = await runWithScores([0.92, 0.81, 0.74, 0.66, 0.4, 0.3]);
    const summary = within(chunksPanel()).getByText("Below threshold (3)");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");

    await user.click(summary);
    expect(details).toHaveAttribute("open");
    const items = within(details).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("docs/c3.md");
    expect(items[0]).toHaveTextContent("0.66");
    expect(items[0]).toHaveTextContent("raw 0.340 (cosine_distance)");
    expect(items[0]).toHaveTextContent("Chunk 3 text scoring 0.66.");
    expect(items[0]).toHaveClass("rejected-chunk");

    setSlider(0.75);
    expect(within(chunksPanel()).getByText("Below threshold (4)")).toBeInTheDocument();
  });

  it("has an empty state", () => {
    render(<ChunksPanel payload={makePayload({}, chunksWithScores([0.9, 0.8]))} />);
    expect(screen.getByText("Below threshold (0)")).toBeInTheDocument();
    expect(screen.getByText("No chunks below threshold")).toBeInTheDocument();
  });
});

describe("TC-RET-008 histogram in Panel 1 follows the slider", () => {
  it("re-colours buckets as the threshold moves", async () => {
    await runWithScores();
    const bar = () => within(chunksPanel()).getAllByRole("listitem", { name: /^0\.6–0\.7/ })[0]!;
    expect(bar()).toHaveAttribute("data-state", "rejected");
    setSlider(0.6);
    await waitFor(() => expect(bar()).toHaveAttribute("data-state", "accepted"));
  });
});
