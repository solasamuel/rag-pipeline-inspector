import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdapterSummary, InspectionPayload, RetrievedChunk } from "@rpi/shared";
import { buildHistogram } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import flats1200Json from "../../../fixtures/payloads/remote-flats-1200.json" with { type: "json" };
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { adapters, fakeApi, makePayload } from "./fixtures";

const FLATS_600 = flatsJson as unknown as InspectionPayload;
const FLATS_1200 = flats1200Json as unknown as InspectionPayload;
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
const NOTES_ADAPTER: AdapterSummary = { id: "notes", kind: "file-directory", status: "connected" };

/** A file-directory run over the same notes: paragraph chunks, cosine similarity. */
function notesPayload(): InspectionPayload {
  const chunk = (id: string, source: string, text: string, score: number, rank: number) =>
    ({
      id,
      source,
      text,
      metadata: {},
      score,
      rawScore: score,
      rawMetric: "cosine_similarity",
      rank,
      rejected: false,
    }) satisfies RetrievedChunk;
  const chunks = [
    chunk(
      "notes/calibration.md#2",
      "notes/calibration.md",
      "Every night starts with calibration frames, in this order: bias, darks, then flat fields.",
      0.82,
      1,
    ),
    chunk(
      "observing/weather.md#0",
      "observing/weather.md",
      "Close the dome above 15 m/s.",
      0.75,
      2,
    ),
  ];
  const base = makePayload({}, chunks);
  return {
    ...base,
    id: "notes-run",
    request: { ...base.request, adapterId: "notes" },
    metadata: {
      ...base.metadata,
      adapterName: "Halden notes",
      adapterKind: "file-directory",
      nativeMetric: "cosine_similarity",
      scoreHistogram: buildHistogram(chunks.map((c) => c.score)),
    },
  };
}

async function openCompare(respond: ApiClient["query"]) {
  const query = vi.fn<ApiClient["query"]>(respond);
  const api = fakeApi(query, {
    getAdapters: async () => [...adapters, REMOTE_ADAPTER, NOTES_ADAPTER],
  });
  const user = userEvent.setup();
  render(<App api={api} />);
  await user.click(await screen.findByRole("button", { name: "Compare" }));
  const compare = screen.getByRole("region", { name: "Compare" });
  await user.type(within(compare).getByRole("textbox", { name: "Compare query" }), "flats");
  const side = (name: "Left" | "Right") => within(compare).getByRole("group", { name });
  await waitFor(() =>
    expect(
      within(side("Left"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toContain("notes (file-directory)"),
  );
  return { user, query, compare, side };
}

describe("TC-HYB-017 compare two budgets on the same remote adapter", () => {
  it("sends each side's budget, highlights chunks packed on one side and shows tokens used", async () => {
    const { user, query, compare, side } = await openCompare(async (request) =>
      copy(request.budgetTokens === 1200 ? FLATS_1200 : FLATS_600),
    );
    for (const name of ["Left", "Right"] as const) {
      await user.selectOptions(
        within(side(name)).getByRole("combobox", { name: "Adapter" }),
        "remote-sample",
      );
      expect(
        within(side(name)).queryByRole("spinbutton", { name: "Top K" }),
      ).not.toBeInTheDocument();
      expect(
        within(side(name)).queryByRole("spinbutton", { name: "Threshold" }),
      ).not.toBeInTheDocument();
    }
    await user.type(
      within(side("Left")).getByRole("spinbutton", { name: "Budget (tokens)" }),
      "600",
    );
    await user.type(
      within(side("Right")).getByRole("spinbutton", { name: "Budget (tokens)" }),
      "1200",
    );
    await user.click(within(compare).getByRole("button", { name: "Run both" }));

    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls.map(([r]) => r.budgetTokens)).toEqual([600, 1200]);
    expect(query.mock.calls.every(([r]) => r.adapterId === "remote-sample")).toBe(true);

    const overlap = await within(compare).findByRole("status", { name: "Overlap" });
    expect(overlap).toHaveTextContent("4 chunks in both · 0 only left · 2 only right");
    const right = within(compare).getByRole("region", { name: "Right result" });
    const onlyRight = [...right.querySelectorAll('[data-only="true"]')];
    expect(onlyRight.map((li) => li.getAttribute("data-chunk-id"))).toEqual([
      "c-calib-flats-exposure",
      "c-calib-darks",
    ]);
    const left = within(compare).getByRole("region", { name: "Left result" });
    expect(left).toHaveTextContent("590 / 600 tokens");
    expect(right).toHaveTextContent("1193 / 1200 tokens");
    expect(within(compare).queryByText(/different index versions/)).not.toBeInTheDocument();
  });

  it("states that the two sides used different index versions", async () => {
    const reindexed = copy(FLATS_1200);
    reindexed.metadata.pipeline!.indexVersion = "seeded-2027-02-01T00:00:00Z-b2";
    const { user, compare, side } = await openCompare(async (request) =>
      request.budgetTokens === 1200 ? reindexed : copy(FLATS_600),
    );
    for (const name of ["Left", "Right"] as const) {
      await user.selectOptions(
        within(side(name)).getByRole("combobox", { name: "Adapter" }),
        "remote-sample",
      );
    }
    await user.type(
      within(side("Right")).getByRole("spinbutton", { name: "Budget (tokens)" }),
      "1200",
    );
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    expect(await within(compare).findByText(/different index versions/)).toHaveTextContent(
      "seeded-2027-01-04T09:12:44Z-a1",
    );
    expect(within(compare).getByText(/different index versions/)).toHaveTextContent(
      "seeded-2027-02-01T00:00:00Z-b2",
    );
  });
});

describe("TC-HYB-019 compare with mixed score kinds shows ranks, not score differences", () => {
  it("names each side's scale, labels the overlap pair and shows ranks only", async () => {
    const { user, compare, side } = await openCompare(async (request) =>
      request.adapterId === "remote-sample" ? copy(FLATS_600) : notesPayload(),
    );
    await user.selectOptions(
      within(side("Left")).getByRole("combobox", { name: "Adapter" }),
      "remote-sample",
    );
    await user.selectOptions(
      within(side("Right")).getByRole("combobox", { name: "Adapter" }),
      "notes",
    );
    await user.click(within(compare).getByRole("button", { name: "Run both" }));

    expect(
      await within(compare).findByText(
        "Left: relative fused score. Right: cosine similarity. Compare ranks, not numbers.",
      ),
    ).toBeInTheDocument();
    expect(within(compare).getByRole("status", { name: "Overlap" })).toHaveTextContent(
      "1 chunk in both · 3 only left · 1 only right",
    );
    const left = within(compare).getByRole("region", { name: "Left result" });
    const right = within(compare).getByRole("region", { name: "Right result" });
    const overview = left.querySelector<HTMLElement>('[data-chunk-id="c-calib-overview"]')!;
    expect(overview).toHaveTextContent("overlaps · right #1");
    const paragraph = right.querySelector<HTMLElement>('[data-chunk-id="notes/calibration.md#2"]')!;
    expect(paragraph).toHaveTextContent("overlaps · left #1");
    // Ranks, never a score or a difference of scores.
    expect(compare.querySelector(".compare-score, .compare-delta")).toBeNull();
    // Each side has its own histogram, on its own scale.
    expect(
      within(left).getByRole("list", { name: "Relative fused score distribution" }),
    ).toBeInTheDocument();
    expect(within(right).getByRole("list", { name: "Score distribution" })).toBeInTheDocument();
  });

  it("leaves two threshold runs as they were", async () => {
    const { user, compare } = await openCompare(async () => makePayload());
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    await within(compare).findByRole("status", { name: "Overlap" });
    expect(within(compare).queryByText(/Compare ranks, not numbers/)).not.toBeInTheDocument();
    expect(compare.querySelectorAll(".compare-score").length).toBeGreaterThan(0);
    expect(within(compare).getAllByText("in both").length).toBeGreaterThan(0);
  });
});
