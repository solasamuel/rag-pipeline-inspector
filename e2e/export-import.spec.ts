import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("TC-HIS-006 export → import round-trip renders identical state", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("sample");
  await page
    .getByRole("textbox", { name: "Query" })
    .fill("How many days do I have to return an item for a refund?");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const panels = page.getByRole("main");
  await expect(panels.getByTestId("response-text")).toContainText("policies/refunds.md");
  await expect(panels.getByText(/sentences attributed/)).toBeVisible();
  const before = await panels.screenshot({ animations: "disabled" });
  const summaryBefore = await page.locator(".run-summary").innerText();

  await page.getByRole("button", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export inspection" });
  await expect(dialog).toContainText(/may contain customer data/i);
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download JSON" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^rag-inspection-\d{8}-\d{6}\.json$/);
  const path = await file.path();
  const exported = JSON.parse(await readFile(path, "utf8"));
  expect(exported).toMatchObject({
    schemaVersion: "1",
    query: "How many days do I have to return an item for a refund?",
  });
  expect(exported.response.attribution.length).toBeGreaterThan(0);

  await page.reload();
  await expect(page.getByRole("button", { name: "Try a sample query" })).toBeVisible();
  await page.getByLabel("Import inspection JSON").setInputFiles(path);
  await expect(page.locator(".run-summary")).toHaveText(summaryBefore);
  await expect(panels.getByText(/sentences attributed/)).toBeVisible();
  await page.mouse.move(0, 0);
  expect(await panels.screenshot({ animations: "disabled" })).toEqual(before);
});
