import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "@rpi/shared";
import type { InspectionPayload } from "@rpi/shared";
import { MALICIOUS } from "@rpi/testing";
import { describe, expect, it, vi } from "vitest";
import dewarJson from "../../../fixtures/payloads/remote-dewar-600.json" with { type: "json" };
import dutyJson from "../../../fixtures/payloads/remote-duty-600.json" with { type: "json" };
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import maliciousJson from "../../../fixtures/payloads/remote-malicious-200.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { ChunksPanel } from "../src/components/ChunksPanel";
import { fakeApi, makePayload } from "./fixtures";

const FLATS = flatsJson as unknown as InspectionPayload;
const DUTY = dutyJson as unknown as InspectionPayload;
const DEWAR = dewarJson as unknown as InspectionPayload;
const MALICIOUS_RUN = maliciousJson as unknown as InspectionPayload;
const copy = (payload: InspectionPayload): InspectionPayload => structuredClone(payload);

async function runRemote(payload: InspectionPayload) {
  const query = vi.fn<ApiClient["query"]>(async () => copy(payload));
  render(<App api={fakeApi(query)} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "q{Enter}");
  await screen.findByRole("slider", { name: "Budget (tokens)" });
  return { user, query };
}

const panel = () => screen.getByRole("region", { name: /retrieved chunks/i });
const card = (id: string) => panel().querySelector<HTMLElement>(`article[data-chunk-id="${id}"]`)!;
const setBudget = (value: number) =>
  fireEvent.change(screen.getByRole("slider", { name: "Budget (tokens)" }), {
    target: { value: String(value) },
  });
/** The provenance table of one chunk, opened. */
function provenance(container: HTMLElement) {
  fireEvent.click(within(container).getByText("Provenance"));
  return within(container).getByRole("table", { name: "Provenance" });
}
const rowOf = (table: HTMLElement, header: string) =>
  within(table).getByRole("rowheader", { name: header }).closest("tr")!;

describe("TC-HYB-008 score bars of a fused ranking are labelled as relative fused scores", () => {
  it("names the meter, captions it and shows raw final, RRF and link boost", () => {
    render(<ChunksPanel payload={copy(DUTY)} />);
    const roster = card("c-ops-duty-roster");
    expect(within(roster).getByRole("meter", { name: "Relative fused score" })).toBeInTheDocument();
    expect(within(roster).getByText("Relative fused score")).toBeVisible();
    expect(within(roster).getByText("rank fusion — not a similarity")).toBeInTheDocument();
    expect(
      within(roster).getByText("final 0.0173 · RRF 0.0133 · link boost 0.0040"),
    ).toBeInTheDocument();
    expect(within(roster).queryByRole("meter", { name: "Score" })).not.toBeInTheDocument();
  });

  it("keeps 'Score' for a v1 payload", () => {
    render(<ChunksPanel payload={makePayload()} />);
    expect(screen.getAllByRole("meter", { name: "Score" }).length).toBeGreaterThan(0);
    expect(screen.queryByText("rank fusion — not a similarity")).not.toBeInTheDocument();
  });

  it("writes 'fused' in the chunk header of a prompt built with scores", () => {
    const built = buildPrompt({
      template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunks: FLATS.retrievedChunks.filter((c) => !c.rejected),
      query: "q",
      includeScoresInPrompt: true,
    });
    expect(built.chunksBlock).toContain("(chunk 1, fused 1.00)");
  });
});

describe("TC-HYB-009 chunk cards say which retrievers found the chunk", () => {
  it("shows badges for both lists, keyword only and vector only", async () => {
    const { user } = await runRemote(DUTY);
    expect(within(card("c-ops-duty-role")).getByText("Keyword #1 · Vector #1")).toBeInTheDocument();
    expect(
      within(card("c-ops-duty-handover")).getByText("Keyword #2 · Vector #3"),
    ).toBeInTheDocument();
    expect(within(card("c-ops-duty-roster")).getByText("Vector only")).toBeInTheDocument();
    // The keyword-only chunk was dropped by the budget; it carries the same badges.
    await user.click(screen.getByText(/Dropped by the packer/));
    const induction = panel().querySelector<HTMLElement>(
      'li[data-chunk-id="c-ops-observer-induction"]',
    )!;
    expect(within(induction).getByText("Keyword only")).toBeInTheDocument();
  });

  it("lists rank and raw score per stage with its direction, and names an absent stage", async () => {
    await runRemote(DUTY);
    const both = provenance(card("c-ops-duty-role"));
    expect(rowOf(both, "Keyword (FTS5 BM25)")).toHaveTextContent("#1");
    expect(rowOf(both, "Keyword (FTS5 BM25)")).toHaveTextContent("BM25 -8.800, lower is better");
    expect(rowOf(both, "Vector (cosine)")).toHaveTextContent("#1");
    expect(rowOf(both, "Vector (cosine)")).toHaveTextContent("cosine 0.810, higher is better");

    const vectorOnly = provenance(card("c-ops-duty-roster"));
    expect(rowOf(vectorOnly, "Keyword (FTS5 BM25)")).toHaveTextContent("not in keyword top 20");
    expect(rowOf(vectorOnly, "Vector (cosine)")).toHaveTextContent("#15");
  });
});

describe("TC-HYB-010 fusion and pack values are shown as returned", () => {
  it("shows the fusion sum, pack position and running total, and a drop reason in words", async () => {
    const { user } = await runRemote(DUTY);
    const roster = provenance(card("c-ops-duty-roster"));
    expect(rowOf(roster, "Fusion")).toHaveTextContent(
      "RRF 0.0133 + link boost 0.0040 = final 0.0173",
    );
    expect(rowOf(roster, "Pack")).toHaveTextContent(
      "75 tokens · position 6 · running total 600 / 600",
    );

    await user.click(screen.getByText(/Dropped by the packer/));
    const dropped = provenance(
      panel().querySelector<HTMLElement>('li[data-chunk-id="c-ops-observer-induction"]')!,
    );
    expect(rowOf(dropped, "Pack")).toHaveTextContent(
      "140 tokens · dropped: did not fit the budget",
    );
  });

  it("says 'no link boost' for a zero boost", async () => {
    await runRemote(DUTY);
    const role = provenance(card("c-ops-duty-role"));
    expect(rowOf(role, "Fusion")).toHaveTextContent("RRF 0.0328, no link boost, final 0.0328");
    expect(
      within(card("c-ops-duty-role")).getByText("final 0.0328 · RRF 0.0328 · no link boost"),
    ).toBeInTheDocument();
  });
});

describe("TC-HYB-011 stage table lists every candidate and sorts by any column", () => {
  const ids = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.getAttribute("data-chunk-id"));
  const header = (table: HTMLElement, name: string) =>
    within(table).getByRole("columnheader", { name });
  const sortBy = (table: HTMLElement, name: string) =>
    fireEvent.click(within(header(table, name)).getByRole("button"));

  async function stageTable() {
    const { user } = await runRemote(FLATS);
    await user.click(screen.getByText(/^Stage table/));
    return screen.getByRole("table", { name: "Every candidate by stage" });
  }

  it("has one row per fused candidate in fused rank order, and a summary", async () => {
    const table = await stageTable();
    expect(ids(table)).toEqual(FLATS.retrievedChunks.map((c) => c.id));
    expect(header(table, "Fused rank")).toHaveAttribute("aria-sort", "ascending");
    for (const name of [
      "Chunk",
      "Keyword rank",
      "BM25",
      "Vector rank",
      "Cosine",
      "RRF",
      "Boost",
      "Final",
      "Tokens",
      "Decision",
    ]) {
      expect(header(table, name)).toBeInTheDocument();
    }
    expect(
      within(panel()).getByText(
        "8 keyword · 9 vector · 11 fused (6 in both) · 4 packed · 590 / 600 tokens",
      ),
    ).toBeInTheDocument();
  });

  it("moves aria-sort to the active column, toggles direction and sorts absent last", async () => {
    const table = await stageTable();
    const absentFromKeyword = ["c-calib-archive-flats", "c-spectro-calib", "c-data-photometry"];

    sortBy(table, "Keyword rank");
    expect(header(table, "Keyword rank")).toHaveAttribute("aria-sort", "ascending");
    expect(header(table, "Fused rank")).not.toHaveAttribute("aria-sort", "ascending");
    expect(ids(table)).toEqual([
      "c-calib-overview",
      "c-calib-flats-exposure",
      "c-camera-filters",
      "c-calib-bias",
      "c-calib-flats-twilight",
      "c-calib-darks",
      "c-calib-flats-lamps",
      "c-cam-cooling",
      ...absentFromKeyword,
    ]);
    sortBy(table, "Keyword rank");
    expect(header(table, "Keyword rank")).toHaveAttribute("aria-sort", "descending");
    expect(ids(table)).toEqual([
      "c-cam-cooling",
      "c-calib-flats-lamps",
      "c-calib-darks",
      "c-calib-flats-twilight",
      "c-calib-bias",
      "c-camera-filters",
      "c-calib-flats-exposure",
      "c-calib-overview",
      ...absentFromKeyword,
    ]);

    // BM25: lower is better, sorted by the value as returned.
    sortBy(table, "BM25");
    expect(header(table, "BM25")).toHaveAttribute("aria-sort", "ascending");
    expect(ids(table).slice(0, 2)).toEqual(["c-calib-overview", "c-calib-flats-exposure"]);
    expect(ids(table).slice(-3)).toEqual(absentFromKeyword);
    sortBy(table, "BM25");
    expect(header(table, "BM25")).toHaveAttribute("aria-sort", "descending");
    expect(ids(table)[0]).toBe("c-cam-cooling");
    expect(ids(table).slice(-3)).toEqual(absentFromKeyword);

    sortBy(table, "Vector rank");
    expect(ids(table)).toEqual([
      "c-camera-filters",
      "c-calib-overview",
      "c-calib-flats-twilight",
      "c-calib-flats-exposure",
      "c-calib-darks",
      "c-calib-bias",
      "c-calib-archive-flats",
      "c-spectro-calib",
      "c-data-photometry",
      "c-calib-flats-lamps",
      "c-cam-cooling",
    ]);
    sortBy(table, "Vector rank");
    expect(header(table, "Vector rank")).toHaveAttribute("aria-sort", "descending");
    expect(ids(table).slice(-2)).toEqual(["c-calib-flats-lamps", "c-cam-cooling"]);

    // Ties keep fused rank order in both directions.
    sortBy(table, "Tokens");
    expect(ids(table)).toEqual([
      "c-calib-flats-lamps",
      "c-calib-bias",
      "c-cam-cooling",
      "c-data-photometry",
      "c-calib-flats-twilight",
      "c-camera-filters",
      "c-spectro-calib",
      "c-calib-darks",
      "c-calib-overview",
      "c-calib-archive-flats",
      "c-calib-flats-exposure",
    ]);
    sortBy(table, "Tokens");
    expect(header(table, "Tokens")).toHaveAttribute("aria-sort", "descending");
    expect(ids(table)).toEqual([
      "c-calib-flats-exposure",
      "c-calib-archive-flats",
      "c-calib-overview",
      "c-calib-darks",
      "c-camera-filters",
      "c-spectro-calib",
      "c-calib-flats-twilight",
      "c-calib-bias",
      "c-cam-cooling",
      "c-data-photometry",
      "c-calib-flats-lamps",
    ]);
    expect(header(table, "Keyword rank")).not.toHaveAttribute("aria-sort", "descending");
  });
});

describe("TC-HYB-012 dropped section groups by reason and marks the next in line", () => {
  const dropped = () => {
    const section = panel().querySelector<HTMLElement>(".rejected-section")!;
    const group = (name: string) =>
      within(section).getByRole("list", { name }).querySelectorAll("li[data-chunk-id]");
    const groupIds = (name: string) =>
      [...group(name)].map((li) => li.getAttribute("data-chunk-id"));
    const nextInLine = () => section.querySelector("[data-next-in-line]");
    return { section, groupIds, nextInLine };
  };

  it("groups over budget and duplicate drops and moves the mark with the budget", async () => {
    const { user } = await runRemote(DEWAR);
    await user.click(screen.getByText("Dropped by the packer (2)"));
    let d = dropped();
    expect(d.groupIds("Over budget")).toEqual(["c-solar-safety"]);
    expect(d.groupIds("Duplicate")).toEqual(["c-cam-dewar-fill-dup"]);
    expect(within(d.section).getByText("90 tokens")).toBeInTheDocument();
    expect(d.nextInLine()).toHaveAttribute("data-chunk-id", "c-solar-safety");
    expect(d.nextInLine()).toHaveTextContent("next in line — needs 10 more tokens");

    setBudget(300);
    d = dropped();
    expect(screen.getByText("Dropped by the packer (4)")).toBeInTheDocument();
    expect(d.groupIds("Over budget")).toEqual(["c-cam-cooling", "c-cam-readout", "c-solar-safety"]);
    expect(d.nextInLine()).toHaveAttribute("data-chunk-id", "c-cam-cooling");
    expect(d.nextInLine()).toHaveTextContent("needs 110 more tokens");

    setBudget(450);
    d = dropped();
    expect(d.groupIds("Over budget")).toEqual(["c-cam-readout", "c-solar-safety"]);
    expect(d.nextInLine()).toHaveAttribute("data-chunk-id", "c-cam-readout");
    expect(d.nextInLine()).toHaveTextContent("needs 70 more tokens");
    expect(d.section.querySelectorAll("[data-next-in-line]")).toHaveLength(1);
    expect(d.groupIds("Duplicate")).toEqual(["c-cam-dewar-fill-dup"]);
  });

  it("keeps 'Below threshold' for a threshold run", () => {
    render(<ChunksPanel payload={makePayload()} />);
    expect(screen.getByText(/^Below threshold/)).toBeInTheDocument();
    expect(screen.queryByText(/Dropped by the packer/)).not.toBeInTheDocument();
  });
});

describe("TC-HYB-013 remote paths, tags and text are rendered as text", () => {
  it("renders TD-MALICIOUS from the fake remote pipeline verbatim and inert", async () => {
    const { user, query } = await runRemote(MALICIOUS_RUN);
    const packed = card("c-outreach-public-nights");
    await user.click(within(packed).getByRole("button", { name: "Show details" }));
    provenance(packed);
    await user.click(screen.getByText(/Dropped by the packer/));
    provenance(panel().querySelector<HTMLElement>('li[data-chunk-id="c-outreach-booking"]')!);
    await user.click(screen.getByText(/^Stage table/));

    const text = panel().textContent ?? "";
    for (const value of Object.values(MALICIOUS)) expect(text).toContain(value);
    const table = screen.getByRole("table", { name: "Every candidate by stage" });
    expect(table.textContent).toContain(`outreach/${MALICIOUS.img}${MALICIOUS.zeroWidth}.md`);
    expect(panel().querySelector("script, img, iframe, object, embed, [onerror]")).toBeNull();
    expect(document.querySelector("img, [onerror]")).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
});
