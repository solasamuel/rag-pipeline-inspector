import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import publicJson from "../../../fixtures/payloads/remote-public-600.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { ChunksPanel } from "../src/components/ChunksPanel";
import { fakeApi, makePayload } from "./fixtures";

const FLATS = flatsJson as unknown as InspectionPayload;
const PUBLIC = publicJson as unknown as InspectionPayload;
const copy = (payload: InspectionPayload): InspectionPayload => structuredClone(payload);

/** Runs one query through the app; the server answers with `respond`. */
async function runRemote(
  respond: (request: Parameters<ApiClient["query"]>[0]) => InspectionPayload,
) {
  const query = vi.fn<ApiClient["query"]>(async (request) => respond(request));
  const api = fakeApi(query);
  const countTokens = vi.spyOn(api, "countTokens");
  render(<App api={api} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "flats{Enter}");
  await screen.findByRole("slider", { name: "Budget (tokens)" });
  const network = () => query.mock.calls.length + countTokens.mock.calls.length;
  return { user, query, network };
}

const panel = () => screen.getByRole("region", { name: /retrieved chunks/i });
const packedIds = () =>
  within(panel())
    .queryAllByRole("article")
    .map((a) => a.getAttribute("data-chunk-id"));
const slider = () => screen.getByRole("slider", { name: "Budget (tokens)" });
const setBudget = (value: number) =>
  fireEvent.change(slider(), { target: { value: String(value) } });
const meter = () => screen.getByRole("list", { name: "Packing meter" });

describe("TC-HYB-002 budget slider re-packs chunks without a network request", () => {
  it("packs the answer at 800 and only what fits at 300, with no request", async () => {
    const { network } = await runRemote(() => copy(FLATS));
    const before = network();
    expect(packedIds()).not.toContain("c-calib-flats-exposure");

    setBudget(800);
    expect(packedIds()).toContain("c-calib-flats-exposure");
    expect(within(panel()).getByText("773 / 800 tokens")).toBeInTheDocument();

    setBudget(300);
    expect(packedIds()).toEqual(["c-calib-overview", "c-calib-bias"]);
    expect(within(panel()).getByText("300 / 300 tokens")).toBeInTheDocument();
    expect(network()).toBe(before);
  });
});

describe("TC-HYB-003 budget slider keyboard operation and value text", () => {
  it("steps 50, Shift 200, Page keys 200, Home and End to the ends", async () => {
    await runRemote(() => copy(FLATS));
    const input = slider();
    input.focus();
    const press = (key: string, shiftKey = false) => fireEvent.keyDown(input, { key, shiftKey });
    press("ArrowRight");
    expect(input).toHaveValue("650");
    expect(input).toHaveAttribute(
      "aria-valuetext",
      "Budget 650 tokens, 4 chunks packed, 590 tokens used",
    );
    press("ArrowRight", true);
    expect(input).toHaveValue("850");
    press("PageDown");
    expect(input).toHaveValue("650");
    press("Home");
    expect(input).toHaveValue("100");
    press("End");
    // Every re-packable candidate totals 1 888 tokens; the range ends at the next step, not budget.max.
    expect(input).toHaveValue("1900");
    expect(input).toHaveAttribute("max", "1900");
    expect(input).toHaveAttribute("min", "100");
  });
});

describe("TC-HYB-004 packing meter shows tokens per packed chunk and the next chunk's shortfall", () => {
  it("one labelled segment per packed chunk and the next in line", async () => {
    await runRemote(() => copy(FLATS));
    const segments = within(meter()).getAllByRole("listitem");
    expect(segments.map((s) => s.getAttribute("aria-label"))).toEqual([
      "[1] notes/calibration.md: 180 tokens",
      "[2] instruments/camera.md: 150 tokens",
      "[3] notes/calibration.md: 140 tokens",
      "[4] notes/calibration.md: 120 tokens",
    ]);
    expect(within(panel()).getByText("590 / 600 tokens")).toBeInTheDocument();
    expect(within(panel()).getByText(/next in line needs 173 more tokens/)).toBeInTheDocument();

    setBudget(800);
    expect(within(meter()).getAllByRole("listitem")).toHaveLength(3);
    expect(within(panel()).getByText(/next in line needs 113 more tokens/)).toBeInTheDocument();
  });

  it("says every candidate is packed when nothing is dropped", () => {
    render(<ChunksPanel payload={copy(PUBLIC)} />);
    expect(within(meter()).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText(/next in line/)).not.toBeInTheDocument();
    expect(screen.getByText(/every candidate is packed/i)).toBeInTheDocument();
  });
});

describe("TC-HYB-005 budget drift banner, re-run and revert", () => {
  it("names the budget, re-runs with budgetTokens, and reverts", async () => {
    const { user, query } = await runRemote((request) => {
      const payload = copy(FLATS);
      if (request.budgetTokens !== undefined) payload.request.budgetTokens = request.budgetTokens;
      return payload;
    });
    setBudget(900);
    expect(
      screen.getByText(/not what the remote pipeline packed: budget 900 instead of 600/),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /^response$/i })).toHaveAttribute(
      "data-stale",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Re-run with these settings" }));
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]![0]).toMatchObject({ budgetTokens: 900 });
    await waitFor(() =>
      expect(screen.queryByText(/not what the remote pipeline packed/)).not.toBeInTheDocument(),
    );

    setBudget(400);
    expect(screen.getByText(/budget 400 instead of 900/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Revert to executed" }));
    expect(slider()).toHaveValue("900");
    expect(screen.queryByText(/not what the remote pipeline packed/)).not.toBeInTheDocument();
  });
});

describe("TC-HYB-006 hints: every candidate packed; approximate re-pack; budget above the context window", () => {
  it("every re-packable candidate packed: the lists are fixed remotely", () => {
    render(<ChunksPanel payload={copy(PUBLIC)} />);
    expect(
      screen.getByText(
        /Every candidate the pipeline returned is packed\. The candidate lists are fixed by the remote pipeline \(20 keyword \+ 20 vector\)/,
      ),
    ).toBeInTheDocument();
  });

  it("an approximate re-pack is labelled with its reason away from the executed budget", async () => {
    await runRemote(() => {
      const payload = copy(FLATS);
      payload.metadata.pipeline!.repack = "approximate";
      payload.metadata.warnings = [
        "Budget preview is approximate: the pipeline packed a; the shared packer gives b under greedy_skip",
      ];
      return payload;
    });
    expect(within(panel()).queryByText(/approximate —/)).not.toBeInTheDocument();
    setBudget(800);
    expect(
      screen.getByText(
        /approximate — the client packer does not reproduce the remote packer for this run/,
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText(/the shared packer gives b under greedy_skip/),
    ).toBeInTheDocument();
  });

  it("advises, without blocking, when budget plus max output exceeds the context window", async () => {
    await runRemote(() => {
      const payload = copy(FLATS);
      // A model with a 200 000-token window.
      payload.request.model = "claude-haiku-4-5";
      payload.request.maxTokens = 199_000;
      return payload;
    });
    expect(within(panel()).queryByText(/context window/)).not.toBeInTheDocument();
    setBudget(1100);
    const hint = within(panel()).getByText(/context window/);
    expect(hint).toHaveTextContent(/1100.*199000.*200000/);
    expect(hint).toHaveTextContent(/different tokenisers/);
    expect(slider()).toHaveValue("1100");
  });
});

describe("TC-HYB-007 threshold-selecting adapters still get the threshold slider", () => {
  it("renders the threshold slider and Below threshold, and no budget controls", () => {
    render(<ChunksPanel payload={makePayload()} onThresholdChange={() => {}} />);
    expect(screen.getByRole("slider", { name: /threshold/i })).toBeInTheDocument();
    expect(screen.getByText(/Below threshold/)).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Budget (tokens)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Packing meter" })).not.toBeInTheDocument();
  });
});
