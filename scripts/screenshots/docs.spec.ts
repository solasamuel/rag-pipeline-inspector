import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { LOCAL_WEB_URL, RESEARCH_WEB_URL } from "../../playwright.config";

// Writes the PNGs under docs/images/ that the README and guides show. Run with
// `pnpm docs:screenshots`; every server is in test mode, so the images are the same on each run.
const OUT = new URL("../../docs/images/", import.meta.url).pathname;
const HUBBLE = "What value of the Hubble constant should I use?";
const FLATS = "What exposure time should I use for flat fields?";
const WIND = "What is the dome's wind limit?";

const region = (page: Page, name: RegExp | string) => page.getByRole("region", { name });
const chunks = (page: Page) => region(page, /retrieved chunks/i);

async function shoot(target: Page | Locator, name: string) {
  await target.screenshot({ path: `${OUT}${name}.png`, animations: "disabled" });
}

test.use({ colorScheme: "light", reducedMotion: "reduce" });

test("the three panels after the sample query", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Query" }).fill(HUBBLE);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(region(page, /^response$/i).getByText(/sentences attributed/)).toBeVisible();
  await page.waitForTimeout(500);
  await shoot(page, "inspector-overview");
});

async function runRemote(page: Page, query: string) {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Adapter" }).selectOption("remote-sample");
  await expect(page.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(chunks(page).getByRole("slider", { name: "Budget (tokens)" })).toBeVisible();
}

test("a remote pipeline: the budget and what the packer dropped", async ({ page }) => {
  await runRemote(page, FLATS);
  await chunks(page)
    .getByText(/^Dropped by the packer/)
    .click();
  const dropped = chunks(page).locator('li[data-chunk-id="c-calib-flats-exposure"]');
  await dropped.scrollIntoViewIfNeeded();
  await shoot(chunks(page), "remote-budget");
});

test("a remote pipeline: the stage table and a chunk's provenance", async ({ page }) => {
  await runRemote(page, WIND);
  const panel = chunks(page);
  await panel.getByText(/^Stage table/).click();
  const table = panel.getByRole("table", { name: "Every candidate by stage" });
  await table.getByRole("columnheader", { name: "Keyword rank" }).getByRole("button").click();
  await table.scrollIntoViewIfNeeded();
  await shoot(panel, "remote-stage-table");
  await panel.getByText(/^Dropped by the packer/).click();
  const item = panel.locator('li[data-chunk-id="c-site-wind-limit"]');
  await item.getByText("Provenance").click();
  await shoot(item, "remote-provenance");
});

test("a local model in local-only mode", async ({ page }) => {
  await page.goto(LOCAL_WEB_URL);
  await page.getByRole("textbox", { name: "Query" }).fill(HUBBLE);
  await page.getByRole("textbox", { name: "Query" }).press("Enter");
  await expect(region(page, /^response$/i)).toContainText("local test model");
  await expect(region(page, /injected prompt/i)).toContainText(/tokens by the server's tokeniser/);
  await page.waitForTimeout(500);
  await shoot(page, "local-model");
});

test("compare two generation providers on the same prompt", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Compare" }).click();
  const compare = region(page, "Compare");
  await compare.getByRole("textbox", { name: "Compare query" }).fill(HUBBLE);
  await compare
    .getByRole("group", { name: "Right" })
    .getByRole("combobox", { name: "Generation provider" })
    .fill("openai-chat:test-model");
  await compare.getByRole("button", { name: "Run both" }).click();
  await expect(
    compare.getByText("Same prompt on both sides — only the generator differs"),
  ).toBeVisible();
  await page.waitForTimeout(500);
  await shoot(page, "compare-providers");
});

test("research mode: the banner, the report and a batch", async ({ page }) => {
  await page.goto(RESEARCH_WEB_URL);
  await page.getByRole("spinbutton", { name: "Threshold" }).fill("0");
  await page.getByRole("textbox", { name: "Query" }).fill("How long do refunds take?");
  await page.getByRole("textbox", { name: "Query" }).press("Enter");
  const report = region(page, "Research report");
  await expect(report).toBeVisible();
  await page.waitForTimeout(500);
  await shoot(page, "research-mode");
  await report.getByRole("spinbutton", { name: "Trials per cell" }).fill("5");
  await report.getByRole("button", { name: "Run batch" }).click();
  await expect(report.getByRole("table", { name: "Batch results" })).toBeVisible();
  await report.getByRole("button", { name: "Download chain events" }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shoot(page, "research-batch");
});
