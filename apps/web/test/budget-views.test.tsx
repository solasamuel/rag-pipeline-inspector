import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdapterSummary, InspectionPayload } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { ChunksPanel } from "../src/components/ChunksPanel";
import { adapters, fakeApi } from "./fixtures";

const FLATS = flatsJson as unknown as InspectionPayload;
const copy = (payload: InspectionPayload): InspectionPayload => structuredClone(payload);

const REMOTE_ADAPTER: AdapterSummary = {
  id: "remote-sample",
  kind: "remote-pipeline",
  status: "connected",
  tokenSet: true,
  capabilities: {
    nativeMetric: "rank_fusion",
    supportsRejected: true,
    maxTopK: 50,
    queryEmbedding: "remote",
    selection: "budget",
    budget: { unit: "tokens", default: 600, min: 100, max: 4000 },
  },
};

function renderApp(respond: () => InspectionPayload = () => copy(FLATS)) {
  const query = vi.fn<ApiClient["query"]>(async () => respond());
  const api = fakeApi(query, { getAdapters: async () => [...adapters, REMOTE_ADAPTER] });
  const countTokens = vi.spyOn(api, "countTokens");
  render(<App api={api} />);
  return { user: userEvent.setup(), query, countTokens };
}

const adapterSelect = () => screen.findByRole("combobox", { name: /adapter/i });

describe("TC-HYB-014 query bar shows Budget instead of Top K and Threshold", () => {
  it("switches the fields with the adapter, omits an empty budget and keeps Top K and Threshold", async () => {
    const { user, query } = renderApp();
    await waitFor(async () =>
      expect(within(await adapterSelect()).getAllByRole("option")).toHaveLength(3),
    );
    const topK = screen.getByRole("spinbutton", { name: "Top K" });
    await user.clear(topK);
    await user.type(topK, "3");
    const threshold = screen.getByRole("spinbutton", { name: "Threshold" });
    await user.clear(threshold);
    await user.type(threshold, "0.6");

    await user.selectOptions(await adapterSelect(), "remote-sample");
    const budget = screen.getByRole("spinbutton", { name: "Budget (tokens)" });
    expect(budget).toHaveValue(null);
    expect(budget).toHaveAccessibleDescription(/empty uses the pipeline's default of 600 tokens/);
    expect(screen.getByText(/This pipeline selects chunks by token budget/)).toBeInTheDocument();
    expect(screen.getByText("Query embedded by the remote pipeline")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "Top K" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "Threshold" })).not.toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: /query/i }), "flats{Enter}");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    const first = query.mock.calls[0]![0];
    expect(first.adapterId).toBe("remote-sample");
    expect(first).not.toHaveProperty("budgetTokens");
    // Pack order applies unless the user names another ordering (ARCHITECTURE §18.7).
    expect(first).not.toHaveProperty("chunkOrdering");

    await user.type(screen.getByRole("spinbutton", { name: "Budget (tokens)" }), "900");
    await user.click(screen.getByRole("button", { name: /^run$/i }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1]![0]).toMatchObject({
      adapterId: "remote-sample",
      budgetTokens: 900,
    });

    await user.selectOptions(await adapterSelect(), "sample");
    expect(screen.getByRole("spinbutton", { name: "Top K" })).toHaveValue(3);
    expect(screen.getByRole("spinbutton", { name: "Threshold" })).toHaveValue(0.6);
    expect(screen.queryByRole("spinbutton", { name: "Budget (tokens)" })).not.toBeInTheDocument();
    expect(screen.queryByText("Query embedded by the remote pipeline")).not.toBeInTheDocument();
  });
});

describe("TC-HYB-014 / TC-RMT-052 an unconnected adapter connects when selected", () => {
  it("connects on selection and then shows the budget field", async () => {
    const { capabilities: _known, ...unconnected } = REMOTE_ADAPTER;
    const connectAdapter = vi.fn<ApiClient["connectAdapter"]>(async () => REMOTE_ADAPTER);
    const api = fakeApi(undefined, {
      getAdapters: async () => [...adapters, { ...unconnected, status: "unconnected" }],
      connectAdapter,
    });
    render(<App api={api} />);
    const user = userEvent.setup();
    await waitFor(async () =>
      expect(within(await adapterSelect()).getAllByRole("option")).toHaveLength(3),
    );
    expect(connectAdapter).not.toHaveBeenCalled();
    await user.selectOptions(await adapterSelect(), "remote-sample");
    expect(connectAdapter).toHaveBeenCalledWith("remote-sample");
    expect(await screen.findByRole("spinbutton", { name: "Budget (tokens)" })).toBeInTheDocument();
  });

  it("shows a failed connection on the option", async () => {
    const { capabilities: _known, ...unconnected } = REMOTE_ADAPTER;
    const api = fakeApi(undefined, {
      getAdapters: async () => [...adapters, { ...unconnected, status: "unconnected" }],
      connectAdapter: async () => {
        throw new Error("RPI_E2E_REMOTE_TOKEN is not set");
      },
    });
    render(<App api={api} />);
    const user = userEvent.setup();
    await waitFor(async () =>
      expect(within(await adapterSelect()).getAllByRole("option")).toHaveLength(3),
    );
    await user.selectOptions(await adapterSelect(), "remote-sample");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /remote-sample/ })).toHaveAttribute(
        "title",
        expect.stringMatching(/RPI_E2E_REMOTE_TOKEN is not set/),
      ),
    );
  });
});

describe("TC-HYB-015 histogram in decision mode", () => {
  const bars = () =>
    within(screen.getByRole("list", { name: "Relative fused score distribution" })).getAllByRole(
      "listitem",
    );
  const bar = (label: RegExp) => bars().find((b) => label.test(b.getAttribute("aria-label")!))!;

  it("marks bars packed, mixed or dropped, has no threshold marker and names rank fusion", () => {
    render(<ChunksPanel payload={copy(FLATS)} />);
    expect(bars()).toHaveLength(10);
    expect(bar(/^0\.9–1\.0/)).toHaveAttribute("aria-label", "0.9–1.0: 5 chunks, 4 packed");
    expect(bar(/^0\.9–1\.0/)).toHaveAttribute("data-state", "mixed");
    expect(bar(/^0\.8–0\.9/)).toHaveAttribute("aria-label", "0.8–0.9: 1 chunk, 0 packed");
    expect(bar(/^0\.8–0\.9/)).toHaveAttribute("data-state", "dropped");
    expect(bar(/^0\.0–0\.1/)).toHaveAttribute("data-state", "dropped");
    expect(screen.queryByTestId("threshold-marker")).not.toBeInTheDocument();
    expect(
      screen.getByText("Relative fused score · rank fusion, not similarity"),
    ).toBeInTheDocument();
  });

  it("updates bar states with the client budget", async () => {
    const { user } = renderApp();
    await user.selectOptions(await adapterSelect(), "remote-sample");
    await user.type(screen.getByRole("textbox", { name: /query/i }), "flats{Enter}");
    const slider = await screen.findByRole("slider", { name: "Budget (tokens)" });
    fireEvent.change(slider, { target: { value: "1900" } });
    expect(bar(/^0\.9–1\.0/)).toHaveAttribute("aria-label", "0.9–1.0: 5 chunks, 5 packed");
    expect(bar(/^0\.9–1\.0/)).toHaveAttribute("data-state", "packed");
    expect(bar(/^0\.8–0\.9/)).toHaveAttribute("data-state", "packed");
    expect(bar(/^0\.0–0\.1/)).toHaveAttribute("data-state", "packed");
    fireEvent.change(slider, { target: { value: "300" } });
    expect(bar(/^0\.9–1\.0/)).toHaveAttribute("aria-label", "0.9–1.0: 5 chunks, 2 packed");
    expect(bar(/^0\.0–0\.1/)).toHaveAttribute("data-state", "dropped");
  });
});

describe("TC-HYB-016 Panel 2 and Panel 3 state what the inspector did for a remote run", () => {
  async function runWith(payload: InspectionPayload) {
    const app = renderApp(() => copy(payload));
    await app.user.selectOptions(await adapterSelect(), "remote-sample");
    await app.user.type(screen.getByRole("textbox", { name: /query/i }), "flats{Enter}");
    await screen.findByRole("slider", { name: "Budget (tokens)" });
    return app;
  }
  const promptPanel = () => screen.getByRole("region", { name: "Injected prompt" });
  const responsePanel = () => screen.getByRole("region", { name: "Response" });

  it("says the provider is not on a private address, without error styling, and does not count", async () => {
    const { countTokens } = await runWith(FLATS);
    expect(
      within(promptPanel()).getByText("Built by the inspector from the packed chunks"),
    ).toBeInTheDocument();
    const panel = responsePanel();
    expect(
      within(panel).getByText("The generation provider is not on a private address"),
    ).toBeInTheDocument();
    expect(panel).toHaveTextContent(/set its `generation` option to "any"/);
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
    expect(panel.querySelector(".stage-error")).toBeNull();
    // Counting sends the prompt to Claude, which the egress rule forbids for this run.
    const count = within(promptPanel()).getByRole("button", { name: "Count exactly" });
    expect(count).toBeDisabled();
    expect(count).toHaveAttribute("title", expect.stringMatching(/not sent to Claude/));
    expect(countTokens).not.toHaveBeenCalled();
  });

  it("says generation is off for a retrieval-only adapter", async () => {
    const payload = copy(FLATS);
    payload.response.skipped = { reason: "adapter_retrieval_only" };
    await runWith(payload);
    const panel = responsePanel();
    expect(within(panel).getByText("Generation is off for this adapter")).toBeInTheDocument();
    expect(panel).toHaveTextContent(/`generation` option is "skip"/);
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the response and attribution as for any adapter when generation ran", async () => {
    const payload = copy(FLATS);
    const sentence = "Take flats before the dome opens.";
    delete payload.response.skipped;
    payload.response = {
      ...payload.response,
      text: sentence,
      inputTokens: 900,
      outputTokens: 9,
      stopReason: "end_turn",
      attribution: [
        {
          sentence,
          sentenceIndex: 0,
          start: 0,
          end: sentence.length,
          chunkIndex: 0,
          chunkId: "c-calib-overview",
          method: "llm",
          confidence: 0.9,
        },
      ],
      attributionStatus: "complete",
    };
    await runWith(payload);
    const panel = responsePanel();
    expect(within(panel).getByText(sentence)).toBeInTheDocument();
    expect(panel).toHaveTextContent("1/1 sentences attributed");
    expect(within(panel).queryByText(/not on a private address/)).not.toBeInTheDocument();
    expect(within(promptPanel()).getByRole("button", { name: "Count exactly" })).toBeEnabled();
  });
});
