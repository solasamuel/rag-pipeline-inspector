import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const QUERY_URL = /\/query(\/stream)?$/;
const FLATS = "What exposure time should I use for flat fields?";
const WIND = "What is the dome's wind limit?";

const chunksPanel = (page: Page) => page.getByRole("region", { name: /retrieved chunks/i });

async function runRemote(page: Page, query: string) {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Adapter" }).selectOption("remote-sample");
  await expect(page.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" })).toBeVisible();
}

test("TC-HYB-027 golden journey: diagnose a budget cut-off", async ({ page }) => {
  await runRemote(page, FLATS);
  const panel = chunksPanel(page);
  const answer = "c-calib-flats-exposure";
  const packedAnswer = panel.locator(`article[data-chunk-id="${answer}"]`);
  await expect(packedAnswer).toHaveCount(0);

  await panel.getByText(/^Dropped by the packer/).click();
  const dropped = panel.locator(`li[data-chunk-id="${answer}"]`);
  await expect(dropped).toContainText("Dropped — over budget");
  await expect(dropped).toContainText("next in line — needs 173 more tokens");

  const slider = panel.getByRole("slider", { name: "Budget (tokens)" });
  await slider.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("800");
  await expect(packedAnswer).toBeVisible();
  const prompt = page.getByRole("region", { name: /injected prompt/i });
  await expect(prompt.getByTestId("full-prompt")).toContainText(
    "Dome flat exposure times by filter",
  );
  await expect(
    page.getByText(/not what the remote pipeline packed: budget 800 instead of 600/),
  ).toBeVisible();

  const rerun = page.waitForResponse(QUERY_URL);
  await page.getByRole("button", { name: "Re-run with these settings" }).click();
  const body = await (await rerun).text();
  expect(body).toContain('"budgetTokens":800');
  expect(body).toContain('"repack":"exact"');
  await expect(page.getByText(/not what the remote pipeline packed/)).toHaveCount(0);
  await expect(packedAnswer).toBeVisible();
  await expect(panel.getByText("773 / 800 tokens", { exact: true })).toBeVisible();
});

test("TC-HYB-028 golden journey: find a keyword-only chunk lost in fusion", async ({ page }) => {
  await runRemote(page, WIND);
  const panel = chunksPanel(page);
  const lost = "c-site-wind-limit";
  await expect(panel.locator(`article[data-chunk-id="${lost}"]`)).toHaveCount(0);

  await panel.getByText(/^Stage table/).click();
  const table = panel.getByRole("table", { name: "Every candidate by stage" });
  await table.getByRole("columnheader", { name: "Keyword rank" }).getByRole("button").click();
  const top = table.locator("tbody tr").first();
  await expect(top).toHaveAttribute("data-chunk-id", lost);
  await expect(top.locator('td[data-label="Keyword rank"]')).toHaveText("#1");
  await expect(top.locator('td[data-label="Vector rank"]')).toContainText("not in vector top 20");
  await expect(top.locator('td[data-label="Fused rank"]')).toHaveText("#7");
  await expect(top.locator('td[data-label="Decision"]')).toHaveText("dropped: over budget");

  await panel.getByText(/^Dropped by the packer/).click();
  const item = panel.locator(`li[data-chunk-id="${lost}"]`);
  await expect(item.getByText("Keyword only")).toBeVisible();
  await item.getByText("Provenance").click();
  const provenance = item.getByRole("table", { name: "Provenance" });
  // 1 / (60 + 1): one list, and no second list contributing.
  await expect(provenance.getByRole("row", { name: /Fusion/ })).toContainText(
    "RRF 0.0164, no link boost, final 0.0164",
  );
  await expect(provenance.getByRole("row", { name: /Vector/ })).toContainText(
    "not in vector top 20",
  );
});

test("TC-HYB-020 compare a remote pipeline with a file-directory adapter over the same notes", async ({
  page,
}) => {
  // Hold every query until two are in flight: a sequential implementation never gets there.
  let arrived = 0;
  let bothArrived!: () => void;
  const inFlight = new Promise<void>((resolve) => (bothArrived = resolve));
  await page.route(QUERY_URL, async (route) => {
    if (++arrived === 2) bothArrived();
    await inFlight;
    await route.continue();
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare.getByRole("textbox", { name: "Compare query" }).fill(FLATS);
  const left = compare.getByRole("group", { name: "Left" });
  const right = compare.getByRole("group", { name: "Right" });
  await left.getByRole("combobox", { name: "Adapter" }).selectOption("remote-sample");
  await expect(left.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();
  await right.getByRole("combobox", { name: "Adapter" }).selectOption("halden-notes");
  await right.getByRole("spinbutton", { name: "Top K" }).fill("10");
  await right.getByRole("spinbutton", { name: "Threshold" }).fill("0.3");
  await compare.getByRole("button", { name: "Run both" }).click();

  await expect(compare.getByRole("status", { name: "Overlap" })).toBeVisible();
  expect(arrived).toBe(2);
  await expect(
    compare.getByText(
      "Left: relative fused score. Right: cosine similarity. Compare ranks, not numbers.",
    ),
  ).toBeVisible();
  const leftResult = compare.getByRole("region", { name: "Left result" });
  await expect(leftResult.getByText(/^overlaps · right #\d+$/).first()).toBeVisible();
  await expect(compare.locator(".compare-score")).toHaveCount(0);
});
