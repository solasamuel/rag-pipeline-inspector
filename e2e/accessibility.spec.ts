import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const panel = (page: Page, name: RegExp) => page.getByRole("region", { name });
/** The UI streams from /query/stream; /query is the fallback. */
const QUERY_URL = /\/query(\/stream)?$/;

/** Serious and critical axe violations, summarised for a readable failure. */
async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test("TC-UI-020 empty state explains the workflow and runs a sample query", async ({ page }) => {
  await page.goto("/");
  const welcome = page.getByRole("region", { name: /debug a rag answer/i });
  const steps = welcome.getByRole("listitem");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(1)).toContainText("Retrieved chunks");
  await expect(steps.nth(2)).toContainText("Injected prompt");
  await expect(steps.nth(3)).toContainText("Response");

  await welcome.getByRole("button", { name: "Try a sample query" }).click();
  await expect(page.getByRole("textbox", { name: "Query" })).not.toHaveValue("");
  await expect(
    panel(page, /retrieved chunks/i)
      .getByRole("article")
      .first(),
  ).toBeVisible();
  await expect(panel(page, /injected prompt/i).getByTestId("full-prompt")).toBeVisible();
  await expect(panel(page, /^response$/i).getByTestId("response-text")).toBeVisible();
  await expect(welcome).toHaveCount(0);
});

test("TC-UI-021 axe finds no serious or critical violations in any state", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Try a sample query" })).toBeVisible();
  expect(await seriousViolations(page), "empty").toEqual([]);

  // Hold the request so the running state can be scanned.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(QUERY_URL, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("textbox", { name: "Query" }).fill("How do I calibrate the spectrograph?");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(panel(page, /^response$/i)).toHaveAttribute("aria-busy", "true");
  expect(await seriousViolations(page), "running").toEqual([]);
  release();

  await expect(panel(page, /^response$/i).getByTestId("response-text")).toBeVisible();
  expect(await seriousViolations(page), "success").toEqual([]);

  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("dialog", { name: "Export inspection" })).toBeVisible();
  expect(await seriousViolations(page), "export dialog").toEqual([]);
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("slider", { name: /threshold/i }).fill("0.5");
  await expect(panel(page, /injected prompt/i).getByRole("status")).toBeVisible();
  expect(await seriousViolations(page), "drifted").toEqual([]);

  await page.unroute(QUERY_URL);
  await page.route(QUERY_URL, (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "ADAPTER_CONNECT_FAILED",
          message: "Cannot reach Chroma at localhost:8000",
          hint: "Start Chroma and check options.url.",
          requestId: "req-1",
        },
      }),
    }),
  );
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert").first()).toContainText("Cannot reach Chroma");
  expect(await seriousViolations(page), "error").toEqual([]);

  await page.unroute(QUERY_URL);
  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare
    .getByRole("textbox", { name: "Compare query" })
    .fill("How do I calibrate the spectrograph?");
  await compare
    .getByRole("group", { name: "Right" })
    .getByRole("spinbutton", { name: "Threshold" })
    .fill("0.5");
  await compare.getByRole("button", { name: "Run both" }).click();
  await expect(compare.getByRole("status", { name: "Overlap" })).toBeVisible();
  expect(await seriousViolations(page), "compare").toEqual([]);
});

/** Presses Tab (or Shift+Tab) until the focused element matches, checking a visible focus ring. */
async function tabTo(page: Page, matches: string, backwards = false) {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
    const state = await page.evaluate((selector) => {
      const el = document.activeElement as HTMLElement | null;
      if (!el?.matches(selector)) return undefined;
      const style = getComputedStyle(el);
      return { outline: style.outlineStyle !== "none" && style.outlineWidth !== "0px" };
    }, matches);
    if (state) {
      expect(state.outline, `visible focus on ${matches}`).toBe(true);
      return;
    }
  }
  throw new Error(`Never reached ${matches} with the keyboard`);
}

test("TC-UI-022 keyboard-only diagnostic loop", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("sample");

  await tabTo(page, 'textarea[aria-label="Query"]');
  await page.keyboard.type("How do I calibrate the spectrograph?");
  await page.keyboard.press("Enter");
  await expect(panel(page, /^response$/i).getByTestId("response-text")).toBeVisible();

  await tabTo(page, ".chunk-card button");
  await page.keyboard.press("Enter");
  await expect(page.locator(".chunk-card button").first()).toHaveAttribute("aria-expanded", "true");

  await tabTo(page, 'input[type="range"]', true);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("slider", { name: /threshold/i })).toHaveValue("0.65");

  await tabTo(page, ".template-input");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nBe brief.");
  await expect(panel(page, /injected prompt/i).getByTestId("full-prompt")).toContainText(
    "Be brief.",
  );

  await tabTo(page, "[data-sentence-index]");
  await expect(page.getByRole("tooltip")).toContainText("instruments/spectrograph.md");
});
