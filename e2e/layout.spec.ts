import { expect, test } from "@playwright/test";
import { RESEARCH_WEB_URL } from "../playwright.config";

// Layouts at the default desktop viewport (1440 x 900) that squeezed text out of reach.

test("TC-HYB-031 a dropped chunk's path stays readable in the dropped section", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Adapter" }).selectOption("remote-sample");
  await page
    .getByRole("textbox", { name: "Query" })
    .fill("What exposure time should I use for flat fields?");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const panel = page.getByRole("region", { name: /retrieved chunks/i });
  await panel.getByText(/^Dropped by the packer/).click();
  const sources = panel.locator("li[data-chunk-id] .chunk-header .source");
  await expect(sources.first()).toBeVisible();
  for (const source of await sources.all()) {
    const { width, height, chars, lineHeight, fits } = await source.evaluate((el) => {
      const style = getComputedStyle(el);
      const probe = document.createElement("span");
      probe.style.font = style.font;
      probe.style.whiteSpace = "nowrap";
      probe.style.position = "absolute";
      probe.textContent = el.textContent;
      document.body.append(probe);
      const natural = probe.getBoundingClientRect().width;
      probe.textContent = "0".repeat(10);
      const tenChars = probe.getBoundingClientRect().width;
      probe.remove();
      const header = el.parentElement!.getBoundingClientRect().width;
      const box = el.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        chars: tenChars,
        lineHeight: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
        fits: natural <= header,
      };
    });
    expect(width, "at least 10 characters wide").toBeGreaterThanOrEqual(chars - 1);
    if (fits) expect(height, "one line").toBeLessThan(lineHeight * 1.5);
  }
});

test("TC-LGN-032 the compare provider field shows a whole provider id", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Compare" }).click();
  const field = page
    .getByRole("region", { name: "Compare" })
    .getByRole("group", { name: "Left" })
    .getByRole("combobox", { name: "Generation provider" });
  await field.fill("claude:claude-sonnet-5-5");
  const { scroll, client } = await field.evaluate((el: HTMLInputElement) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
});

test("TC-ATK-027 the three panels keep their height above the research report", async ({
  page,
}) => {
  await page.goto(RESEARCH_WEB_URL);
  await page.getByRole("spinbutton", { name: "Threshold" }).fill("0");
  await page.getByRole("textbox", { name: "Query" }).fill("How long do refunds take?");
  await page.getByRole("textbox", { name: "Query" }).press("Enter");
  await expect(page.getByRole("region", { name: "Research report" })).toBeVisible();
  const rem = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  for (const name of [/retrieved chunks/i, /injected prompt/i, /^response$/i]) {
    const box = (await page.getByRole("region", { name }).boundingBox())!;
    expect(box.height, String(name)).toBeGreaterThanOrEqual(28 * rem - 1);
  }
  const report = page.getByRole("region", { name: "Research report" });
  await report.getByRole("button", { name: "Run batch" }).scrollIntoViewIfNeeded();
  await expect(report.getByRole("button", { name: "Run batch" })).toBeInViewport();
});
