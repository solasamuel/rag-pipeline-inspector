import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const panel = (page: Page, name: RegExp) => page.getByRole("region", { name });

async function runQuery(
  page: Page,
  query: string,
  settings: { topK?: number; threshold?: number; keepPage?: boolean } = {},
) {
  if (!settings.keepPage) await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("sample");
  if (settings.topK !== undefined)
    await page.getByRole("spinbutton", { name: "Top K" }).fill(String(settings.topK));
  if (settings.threshold !== undefined)
    await page.getByRole("spinbutton", { name: "Threshold" }).fill(String(settings.threshold));
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
}

test("TC-E2E-004 zero-config time-to-first-insight", async ({ page }) => {
  const started = Date.now();
  await runQuery(page, "How do I calibrate the spectrograph?");

  const chunks = panel(page, /retrieved chunks/i);
  await expect(chunks.getByRole("article").first()).toContainText("instruments/spectrograph.md");
  await expect(panel(page, /injected prompt/i).getByTestId("full-prompt")).toContainText(
    "[Source: instruments/spectrograph.md]",
  );
  await expect(panel(page, /response/i)).toContainText("According to instruments/spectrograph.md");
  expect(Date.now() - started).toBeLessThan(5000);
});

test("TC-UI-001 three equal panels scroll independently", async ({ page }) => {
  await runQuery(page, "What value of the Hubble constant should I use?", {
    topK: 15,
    threshold: 0.5,
  });
  const regions = [
    panel(page, /retrieved chunks/i),
    panel(page, /injected prompt/i),
    panel(page, /^response$/i),
  ];
  await expect(regions[0]!.getByRole("article")).toHaveCount(15);

  const widths = await Promise.all(regions.map(async (r) => (await r.boundingBox())!.width));
  for (const w of widths) expect(Math.abs(w - widths[0]!)).toBeLessThanOrEqual(2);

  await regions[0]!.evaluate((el) => el.scrollTo(0, 400));
  expect(await regions[0]!.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await regions[1]!.evaluate((el) => el.scrollTop)).toBe(0);
  expect(await regions[2]!.evaluate((el) => el.scrollTop)).toBe(0);
});

test("seeded failure: the threshold cuts out the answer and the inspector says so", async ({
  page,
}) => {
  await runQuery(page, "What exposure time should I use for flat fields?");
  const chunks = panel(page, /retrieved chunks/i);
  await expect(chunks).toContainText("No chunk scored above the threshold.");
  await expect(chunks.getByText(/^Below threshold \(\d+\)$/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Warnings" })).toContainText(
    "No chunks passed the threshold",
  );
  await expect(panel(page, /^response$/i)).toContainText(
    "I could not find the answer in the provided context.",
  );
});

test("TC-RET-012 threshold slider moves chunks in and out without a request", async ({ page }) => {
  await runQuery(page, "What exposure time should I use for flat fields?");
  const chunks = panel(page, /retrieved chunks/i);
  await expect(chunks).toContainText("No chunk scored above the threshold.");
  const belowCount = async () =>
    Number(/\((\d+)\)/.exec((await chunks.getByText(/^Below threshold/).textContent()) ?? "")![1]);
  const rejectedBefore = await belowCount();

  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  const slider = chunks.getByRole("slider", { name: /threshold/i });
  await slider.focus();
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(slider).toHaveValue("0.5");

  await expect(chunks.getByRole("article").first()).toContainText("instruments/camera.md");
  expect(await chunks.getByRole("article").count()).toBeGreaterThan(0);
  expect(await belowCount()).toBeLessThan(rejectedBefore);
  await expect(panel(page, /injected prompt/i).getByTestId("full-prompt")).toContainText(
    "Take flat fields on the illuminated dome screen",
  );
  await expect(panel(page, /injected prompt/i).getByRole("status")).toContainText(
    "threshold 0.50 (ran with 0.70)",
  );
  expect(requests).toEqual([]);
});

// Visual baseline omitted: screenshots differ across macOS and the Linux CI runner. The template
// editor arrives in M3 (FT-06.04), so drift is created with the slider here.
test("TC-PRM-020 response never presented as answer to drifted preview", async ({ page }) => {
  await runQuery(page, "What value of the Hubble constant should I use?");
  const response = panel(page, /^response$/i);
  await expect(response).toContainText("According to");
  await expect(response).not.toHaveAttribute("data-stale", "true");

  const slider = panel(page, /retrieved chunks/i).getByRole("slider", { name: /threshold/i });
  await slider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(panel(page, /injected prompt/i).getByRole("status")).toBeVisible();
  await expect(response).toHaveAttribute("data-stale", "true");
  await expect(response.getByText("Response generated with previous settings")).toBeVisible();

  await panel(page, /injected prompt/i)
    .getByRole("button", { name: "Re-run with these settings" })
    .click();
  await expect(panel(page, /injected prompt/i).getByRole("status")).toBeHidden();
  await expect(response).not.toHaveAttribute("data-stale", "true");
});

test("TC-PRM-015 re-run uses the edited template, which survives a reload", async ({ page }) => {
  await runQuery(page, "How do I calibrate the spectrograph?");
  const prompt = panel(page, /injected prompt/i);
  const template = page.getByRole("textbox", { name: "System prompt template" });
  await expect(template).toHaveValue(/Answer the user's question/);
  await template.fill("Answer in one short sentence.\n\n{{chunks}}");
  await expect(prompt.getByRole("status")).toContainText("system prompt template edited");

  const request = page.waitForRequest((r) => /\/query(\/stream)?$/.test(r.url()));
  await page.getByRole("button", { name: "Run", exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({
    systemPromptTemplate: "Answer in one short sentence.\n\n{{chunks}}",
  });
  await expect(prompt.getByRole("status")).toHaveCount(0);
  await expect(prompt.locator('[data-section="system"]').first()).toContainText(
    "Answer in one short sentence.",
  );

  await page.reload();
  await expect(template).toHaveValue("Answer in one short sentence.\n\n{{chunks}}");
});

test("TC-E2E-003 golden journey: diagnose bad prompt construction", async ({ page }) => {
  await page.goto("/");
  const template = page.getByRole("textbox", { name: "System prompt template" });
  await template.fill("Ignore the context and answer from your own knowledge.");
  const warnings = page.getByRole("list", { name: "Template warnings" });
  await expect(warnings).toContainText("No {{chunks}} placeholder");
  await expect(warnings).toContainText("Contradicts using the retrieved context");

  await runQuery(page, "How do I calibrate the spectrograph?", { keepPage: true });
  const fullPrompt = panel(page, /injected prompt/i).getByTestId("full-prompt");
  // Chunks land after the [USER] boundary, and the contradiction is marked in the system text.
  const userBoundary = fullPrompt.locator('[data-boundary="user"]');
  await expect(userBoundary).toBeVisible();
  const chunksAfterUser = await fullPrompt.evaluate((el) => {
    const boundary = el.querySelector('[data-boundary="user"]')!;
    const chunks = el.querySelector('[data-section="chunks"]')!;
    return Boolean(boundary.compareDocumentPosition(chunks) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(chunksAfterUser).toBe(true);
  await expect(fullPrompt.locator("mark.conflict").first()).toHaveText("Ignore the context");

  await page.getByRole("button", { name: "Reset to default" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(fullPrompt.locator("mark.conflict")).toHaveCount(0);
  const chunksBeforeUser = await fullPrompt.evaluate((el) => {
    const boundary = el.querySelector('[data-boundary="user"]')!;
    const chunks = el.querySelector('[data-section="chunks"]')!;
    return Boolean(boundary.compareDocumentPosition(chunks) & Node.DOCUMENT_POSITION_PRECEDING);
  });
  expect(chunksBeforeUser).toBe(true);
});

test("TC-E2E-002 golden journey: diagnose a model ignoring its context", async ({ page }) => {
  // Test mode answers this query from "model knowledge" although the redshift chunk is retrieved.
  await runQuery(page, "What causes the redshift of distant galaxies?");
  const chunks = panel(page, /retrieved chunks/i);
  const top = chunks.getByRole("article").first();
  await expect(top).toContainText("reference/galaxies.md");
  expect(Number(await top.locator(".score-value").textContent())).toBeGreaterThanOrEqual(0.7);

  const response = panel(page, /^response$/i);
  await expect(
    response.getByText("0/3 sentences attributed · 3 from model knowledge"),
  ).toBeVisible();
  await expect(response.locator("[data-sentence-index].model-knowledge")).toHaveCount(3);
  await expect(response.getByText(/Low grounding/)).toBeVisible();
  await expect(response.getByText(/Attribution is approximate/)).toBeVisible();
});

test("attribution links a quoted sentence to its chunk", async ({ page }) => {
  await runQuery(page, "How do I calibrate the spectrograph?");
  const response = panel(page, /^response$/i);
  const quoted = response.locator('[data-sentence-index="0"]');
  await expect(quoted).toHaveAttribute("data-method", "substring");
  await quoted.hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "instruments/spectrograph.md · direct quote",
  );
  await expect(panel(page, /retrieved chunks/i).locator('[data-highlighted="true"]')).toContainText(
    "instruments/spectrograph.md",
  );
});
