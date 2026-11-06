import { expect, test } from "@playwright/test";

const QUERY_URL = /\/query(\/stream)?$/;

test("TC-HIS-005 compare view runs both sides in parallel and highlights differences", async ({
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
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("sample");
  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare
    .getByRole("textbox", { name: "Compare query" })
    .fill("How many days do I have to return an item for a refund?");
  await compare
    .getByRole("group", { name: "Left" })
    .getByRole("spinbutton", { name: "Threshold" })
    .fill("0.7");
  await compare
    .getByRole("group", { name: "Right" })
    .getByRole("spinbutton", { name: "Threshold" })
    .fill("0.5");
  await compare.getByRole("button", { name: "Run both" }).click();

  await expect(compare.getByRole("status", { name: "Overlap" })).toHaveText(
    "4 chunks in both · 0 only left · 1 only right",
  );
  expect(arrived).toBe(2);

  const left = compare.getByRole("region", { name: "Left result" });
  const right = compare.getByRole("region", { name: "Right result" });
  const onlyRight = right.locator('[data-only="true"]');
  await expect(onlyRight).toHaveCount(1);
  await expect(onlyRight).toContainText("help/orders.md");
  await expect(left.locator('[data-only="true"]')).toHaveCount(0);
  for (const side of [left, right]) {
    await expect(side.getByRole("list", { name: "Score distribution" })).toBeVisible();
    await expect(side.getByTestId("compare-response")).toContainText("policies/refunds.md");
  }
});
