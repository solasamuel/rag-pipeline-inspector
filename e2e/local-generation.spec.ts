import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { LOCAL_WEB_URL } from "../playwright.config";

const SAMPLE = "What value of the Hubble constant should I use?";
const NOTE =
  "This is the JSON sent to the server. The server applies its own chat template before tokenising; the inspector does not see the final token string.";

const panel = (page: Page, name: RegExp) => page.getByRole("region", { name });

/** Every axe violation at WCAG 2.x A, AA and AAA, plus enhanced contrast (1.4.6). */
async function aaaViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag2aaa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .options({ rules: { "color-contrast-enhanced": { enabled: true } } })
    .analyze();
  return violations.map(
    (v) =>
      `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).join("; ")}`,
  );
}

async function runLocal(page: Page, threshold?: string) {
  await page.goto(LOCAL_WEB_URL);
  if (threshold !== undefined) {
    const field = page.getByRole("spinbutton", { name: "Threshold" });
    await field.fill(threshold);
  }
  await page.getByRole("textbox", { name: "Query" }).fill(SAMPLE);
  await page.getByRole("textbox", { name: "Query" }).press("Enter");
}

/** At least 44×44 px, and a 3 px solid ring when focused from the keyboard. */
async function expectTarget(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  expect(box.width, String(target)).toBeGreaterThanOrEqual(44);
  expect(box.height, String(target)).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Tab");
  await target.focus();
  const ring = await target.evaluate((el) => {
    const style = getComputedStyle(el);
    return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
  });
  expect(ring, String(target)).toEqual({ width: 3, style: "solid" });
}

test("TC-LGN-030 golden journey: inspect a run on a local model", async ({ page }) => {
  await runLocal(page);
  const prompt = panel(page, /injected prompt/i);
  const response = panel(page, /^response$/i);
  await expect(response).toContainText("This answer comes from the local test model.");
  await expect(prompt.getByText(NOTE)).toBeVisible();
  await expect(prompt).toContainText(/\d+ tokens by the server's tokeniser/);
  await expect(prompt).toContainText("of the 100-token context window (from the server)");
  await expect(page.getByRole("status", { name: "Local-only mode" })).toBeVisible();

  await page.getByRole("spinbutton", { name: "Threshold" }).fill("0.5");
  await page.getByRole("button", { name: /^run$/i }).click();
  await expect(response.getByRole("alert")).toContainText("over the 100-token context window");
  await expect(response.getByRole("alert")).toContainText("GENERATION_FAILED");
  await expect(
    panel(page, /retrieved chunks/i)
      .locator("[data-chunk-id]")
      .first(),
  ).toBeVisible();
  await expect(prompt.getByTestId("full-prompt")).toContainText("Hubble");
});

test("TC-LGN-029 axe AA and AAA scans of the provider states", async ({ page }) => {
  // Local-provider success with the chat-template note, pass 2 off, and the local-only indicator.
  await runLocal(page);
  await expect(panel(page, /^response$/i)).toContainText("local test model");
  await expect(page.getByRole("checkbox", { name: /Attribution pass 2/ })).not.toBeChecked();
  expect(await aaaViolations(page)).toEqual([]);

  // A refused prompt.
  await runLocal(page, "0.5");
  await expect(panel(page, /^response$/i).getByRole("alert")).toBeVisible();
  expect(await aaaViolations(page)).toEqual([]);

  // Provider compare on the main server: Claude against the fake chat server.
  await page.goto("/");
  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare.getByRole("textbox", { name: "Compare query" }).fill(SAMPLE);
  await compare
    .getByRole("group", { name: "Right" })
    .getByRole("combobox", { name: "Generation provider" })
    .fill("openai-chat:test-model");
  await compare.getByRole("button", { name: "Run both" }).click();
  await expect(
    compare.getByText("Same prompt on both sides — only the generator differs"),
  ).toBeVisible();
  expect(await aaaViolations(page)).toEqual([]);
});

test("TC-LGN-029 the pass 2 toggle and the provider pickers are keyboard operable, 44×44 px, with a 3 px ring", async ({
  page,
}) => {
  await runLocal(page);
  const toggle = page.getByRole("checkbox", { name: /Attribution pass 2/ });
  await expect(toggle).toBeVisible();
  await expectTarget(page, toggle);
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();

  await page.goto("/");
  await page.getByRole("button", { name: "Compare" }).click();
  for (const side of ["Left", "Right"]) {
    const picker = page
      .getByRole("group", { name: side })
      .getByRole("combobox", { name: "Generation provider" });
    await expectTarget(page, picker);
    await page.keyboard.type("openai-chat:test-model");
    await expect(picker).toHaveValue("openai-chat:test-model");
  }
  // Token-source labels are text beside the number.
  await runLocal(page);
  await expect(
    panel(page, /injected prompt/i).getByText(/tokens by the server's tokeniser, not counting/),
  ).toBeVisible();
});
