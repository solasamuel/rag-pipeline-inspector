import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const summaryQuery = (page: Page) => page.locator(".run-summary q");

async function run(page: Page, query: string) {
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(summaryQuery(page)).toHaveText(query);
}

test("TC-HIS-003 restore from history brings back payload, threshold and template", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("sample");
  const threshold = page.getByRole("spinbutton", { name: "Threshold" });
  const template = page.getByRole("textbox", { name: "System prompt template" });

  // First run: threshold 0.6 and an edited template.
  await threshold.fill("0.6");
  await template.fill("First run template.\n\n{{chunks}}");
  await run(page, "How do I calibrate the spectrograph?");

  // Second run: different threshold and template.
  await threshold.fill("0.75");
  await template.fill("Second run template.\n\n{{chunks}}");
  await run(page, "What exposure time should I use for flat fields?");

  await page.getByRole("button", { name: "History (2)" }).click();
  const drawer = page.getByRole("region", { name: "History" });
  const entries = drawer.getByRole("listitem");
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(1)).toContainText("How do I calibrate the spectrograph?");
  await entries
    .nth(1)
    .getByRole("button", { name: /restore/i })
    .click();

  await expect(summaryQuery(page)).toHaveText("How do I calibrate the spectrograph?");
  await expect(threshold).toHaveValue("0.6");
  await expect(template).toHaveValue("First run template.\n\n{{chunks}}");
  await expect(
    page
      .getByRole("region", { name: /injected prompt/i })
      .locator('[data-section="system"]')
      .first(),
  ).toContainText("First run template.");

  await drawer.getByRole("button", { name: "Clear history" }).click();
  await drawer.getByRole("button", { name: "Delete" }).click();
  await expect(entries).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "History (0)" })).toBeVisible();
});
