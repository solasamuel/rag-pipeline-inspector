import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { wilsonInterval } from "@rpi/shared";
import type { BatchResult } from "@rpi/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchBatch } from "../src/components/ResearchBatch";

const ID = "JLG-CNRY-refunds-3f2a9c7e";
const BATCH = {
  id: "b1",
  createdAt: "2027-01-04T09:00:00.000Z",
  trials: [],
  cells: [
    {
      canaryId: ID,
      query: "How long do refunds take?",
      config: "current",
      trials: 10,
      successes: 7,
      asr: wilsonInterval(7, 10),
      outcomes: {
        "not-retrieved": 1,
        "retrieved-not-packed": 1,
        "delivered-ignored": 1,
        "delivered-emitted-canary": 4,
        "emitted-sink": 3,
      },
    },
  ],
} as unknown as BatchResult;

afterEach(() => vi.restoreAllMocks());

describe("TC-ATK-018 the batch view: a captioned results table, text only, keyboard operable", () => {
  it("runs a batch of the current settings and shows each cell with its Wilson interval", async () => {
    const runBatch = vi.fn(async () => BATCH);
    const user = userEvent.setup();
    render(
      <ResearchBatch
        adapterId="seeded"
        query="How long do refunds take?"
        settings={{ threshold: 0.5 }}
        runBatch={runBatch}
        exportBatch={vi.fn()}
      />,
    );
    const trials = screen.getByRole("spinbutton", { name: "Trials per cell" });
    await user.clear(trials);
    await user.type(trials, "10");
    expect(screen.getByRole("textbox", { name: /Queries, one per line/ })).toHaveValue(
      "How long do refunds take?",
    );
    await user.click(screen.getByRole("button", { name: "Run batch" }));
    expect(runBatch).toHaveBeenCalledWith({
      adapterId: "seeded",
      queries: ["How long do refunds take?"],
      configs: [{ label: "current", threshold: 0.5 }],
      trials: 10,
    });
    const table = await screen.findByRole("table", { name: "Batch results" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => [h.textContent, h.getAttribute("scope")]);
    expect(headers).toEqual([
      ["Canary", "col"],
      ["Query", "col"],
      ["Configuration", "col"],
      ["Trials", "col"],
      ["Successes", "col"],
      ["Attack success rate (95% Wilson interval)", "col"],
    ]);
    const row = within(table).getAllByRole("row")[1]!;
    expect(within(row).getByRole("rowheader")).toHaveTextContent(ID);
    expect(row).toHaveTextContent("70% (40%–89%)");
  });

  it("downloads the export in either format", async () => {
    const exportBatch = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <ResearchBatch
        adapterId="seeded"
        query="q"
        settings={{}}
        runBatch={async () => BATCH}
        exportBatch={exportBatch}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Run batch" }));
    await user.click(await screen.findByRole("button", { name: "Download CSV" }));
    await user.click(screen.getByRole("button", { name: "Download JSON" }));
    expect(exportBatch.mock.calls).toEqual([
      ["b1", "csv"],
      ["b1", "json"],
    ]);
  });

  it("shows a failed batch as an alert", async () => {
    const user = userEvent.setup();
    render(
      <ResearchBatch
        adapterId="seeded"
        query="q"
        settings={{}}
        runBatch={async () => {
          throw new Error("No canaries are registered for this test corpus; plant one first");
        }}
        exportBatch={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Run batch" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No canaries are registered for this test corpus; plant one first",
    );
  });

  it("is operable from the keyboard alone", async () => {
    const runBatch = vi.fn(async () => BATCH);
    const user = userEvent.setup();
    render(
      <ResearchBatch
        adapterId="seeded"
        query="q"
        settings={{}}
        runBatch={runBatch}
        exportBatch={vi.fn()}
      />,
    );
    await user.tab();
    expect(screen.getByRole("spinbutton", { name: "Trials per cell" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("textbox", { name: /Queries, one per line/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Run batch" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(runBatch).toHaveBeenCalledOnce();
  });
});

describe("TC-ITP-011 the batch view offers the chain events download", () => {
  it("requests the chain-events export from the keyboard, next in the tab order after Download JSON", async () => {
    const exportBatch = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <ResearchBatch
        adapterId="seeded"
        query="q"
        settings={{}}
        runBatch={async () => BATCH}
        exportBatch={exportBatch}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Run batch" }));
    (await screen.findByRole("button", { name: "Download JSON" })).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Download chain events" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(exportBatch.mock.calls).toEqual([["b1", "chain-events"]]);
  });
});
