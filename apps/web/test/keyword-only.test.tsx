import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import keywordOnlyJson from "../../../fixtures/payloads/remote-keyword-only-600.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { fakeApi } from "./fixtures";

const KEYWORD_ONLY = keywordOnlyJson as unknown as InspectionPayload;

async function run() {
  const query = vi.fn<ApiClient["query"]>(async () => structuredClone(KEYWORD_ONLY));
  render(<App api={fakeApi(query)} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "q{Enter}");
  await screen.findByRole("slider", { name: "Budget (tokens)" });
}

const panel = () => screen.getByRole("region", { name: /retrieved chunks/i });
const card = (id: string) => panel().querySelector<HTMLElement>(`article[data-chunk-id="${id}"]`)!;

describe("TC-HYB-032 a keyword-only pipeline is described as keyword only", () => {
  it("names one keyword list and says the vector stage is declared but not in use", async () => {
    await run();
    const line = panel().querySelector<HTMLElement>(".pipeline-line")!;
    expect(line).toHaveTextContent(/^Keyword-only retrieval: a keyword list \(BM25, top 20\)/);
    expect(line).toHaveTextContent(/vector stage is declared but not in use/i);
    expect(line).not.toHaveTextContent(/hybrid/i);
    expect(line).not.toHaveTextContent(/vector list/i);
    expect(line).not.toHaveTextContent(/top 0/);
  });

  it("has no vector row in provenance and no vector column or count in the stage table", async () => {
    await run();
    const wind = card("c-site-wind-limit");
    fireEvent.click(within(wind).getByText("Provenance"));
    const table = within(wind).getByRole("table", { name: "Provenance" });
    expect(within(table).getByRole("rowheader", { name: "Keyword (FTS5 BM25)" })).toBeVisible();
    expect(within(table).queryByRole("rowheader", { name: /vector/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText(/^Stage table/));
    const stages = screen.getByRole("table", { name: "Every candidate by stage" });
    expect(within(stages).getByRole("columnheader", { name: /keyword rank/i })).toBeVisible();
    expect(within(stages).queryByRole("columnheader", { name: /vector/i })).not.toBeInTheDocument();
    const summary = panel().querySelector<HTMLElement>(".stage-summary")!;
    expect(summary).toHaveTextContent(/^8 keyword · 8 fused · 6 packed · \d+ \/ 600 tokens$/);

    expect(panel()).not.toHaveTextContent(/top 0/);
    expect(panel()).not.toHaveTextContent(/not in vector/);
  });

  it("badges a chunk with its keyword rank, not as keyword only", async () => {
    await run();
    expect(within(card("c-site-wind-limit")).getByText("Keyword #1")).toBeInTheDocument();
    expect(within(panel()).queryByText("Keyword only")).not.toBeInTheDocument();
  });
});
