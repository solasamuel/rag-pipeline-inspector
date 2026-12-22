import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const QUERY_URL = /\/query(\/stream)?$/;
const FLATS = "What exposure time should I use for flat fields?";

const panel = (page: Page, name: RegExp) => page.getByRole("region", { name });
const chunksPanel = (page: Page) => panel(page, /retrieved chunks/i);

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

/** Runs a query on the seeded remote pipeline from a fresh page. */
async function runRemote(page: Page, query = FLATS) {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Adapter" }).selectOption("remote-sample");
  await expect(page.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" })).toBeVisible();
}

/** Serves the next run's response with `edit` applied to its body text. */
async function editNextRun(page: Page, edit: (body: string) => string) {
  await page.route(QUERY_URL, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: edit(await response.text()) });
  });
}

test("TC-HYB-021 axe finds no WCAG 2.2 A, AA or AAA violations in the hybrid states", async ({
  page,
}) => {
  const found: string[] = [];
  const check = async (label: string) => {
    for (const v of await aaaViolations(page)) found.push(`[${label}] ${v}`);
  };

  await runRemote(page);
  await check("remote success");

  await chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" }).fill("900");
  await expect(page.getByText(/not what the remote pipeline packed/)).toBeVisible();
  await check("budget drifted");

  await chunksPanel(page)
    .getByText(/^Stage table/)
    .click();
  await chunksPanel(page)
    .getByRole("columnheader", { name: "Keyword rank" })
    .getByRole("button")
    .click();
  await check("stage table sorted");

  await chunksPanel(page)
    .getByText(/^Dropped by the packer/)
    .click();
  await chunksPanel(page).getByText("Provenance").first().click();
  await check("dropped section expanded");

  await editNextRun(page, (body) => body.replaceAll('"repack":"exact"', '"repack":"approximate"'));
  await runRemote(page);
  await chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" }).fill("900");
  await expect(chunksPanel(page).getByText(/^approximate —/)).toBeVisible();
  await check("approximate re-pack");
  await page.unroute(QUERY_URL);

  await editNextRun(page, (body) =>
    body.replaceAll('"provider_not_private"', '"adapter_retrieval_only"'),
  );
  await runRemote(page);
  await expect(page.getByText("Generation is off for this adapter")).toBeVisible();
  await check("retrieval-only");
  await page.unroute(QUERY_URL);

  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare.getByRole("textbox", { name: "Compare query" }).fill(FLATS);
  await compare
    .getByRole("group", { name: "Left" })
    .getByRole("combobox", { name: "Adapter" })
    .selectOption("remote-sample");
  await compare
    .getByRole("group", { name: "Right" })
    .getByRole("combobox", { name: "Adapter" })
    .selectOption("halden-notes");
  await compare.getByRole("button", { name: "Run both" }).click();
  await expect(compare.getByText(/Compare ranks, not numbers/)).toBeVisible();
  await check("compare with mixed scales");

  expect(found).toEqual([]);
});

/** Presses Tab until the focused element matches, failing after `limit` presses. */
async function tabTo(page: Page, matches: (el: Element) => boolean, what: string, limit = 80) {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate(`(${matches.toString()})(document.activeElement)`);
    if (hit) {
      const ring = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement!);
        return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
      });
      expect(ring.style, `${what} focus ring`).toBe("solid");
      expect(ring.width, `${what} focus ring`).toBeGreaterThanOrEqual(3);
      return;
    }
  }
  throw new Error(`Tab never reached ${what}`);
}

test("TC-HYB-022 the budget loop works by keyboard alone", async ({ page }) => {
  await page.goto("/");
  await tabTo(page, (el) => el.getAttribute("aria-label") === "Adapter", "the adapter selector");
  await page.keyboard.type("remote-sample");
  await expect(page.getByRole("combobox", { name: "Adapter" })).toHaveValue("remote-sample");
  await expect(page.getByRole("spinbutton", { name: "Budget (tokens)" })).toBeVisible();

  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("textbox", { name: "Query" })).toBeFocused();
  await page.keyboard.type(FLATS);
  await page.keyboard.press("Enter");
  const slider = chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" });
  await expect(slider).toBeVisible();

  await tabTo(page, (el) => el.getAttribute("type") === "range", "the budget slider");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("800");
  // The packed list re-rendered; focus stayed on the slider.
  await expect(slider).toBeFocused();
  await expect(
    chunksPanel(page).locator('article[data-chunk-id="c-calib-flats-exposure"]'),
  ).toBeVisible();

  await tabTo(
    page,
    (el) => el.tagName === "SUMMARY" && /^Dropped by the packer/.test(el.textContent ?? ""),
    "the dropped section",
  );
  await page.keyboard.press("Enter");
  await expect(chunksPanel(page).locator(".rejected-section")).toHaveAttribute("open", "");

  await tabTo(
    page,
    (el) => el.tagName === "SUMMARY" && el.textContent === "Provenance",
    "a provenance toggle",
  );
  await page.keyboard.press("Enter");
  await expect(chunksPanel(page).getByRole("table", { name: "Provenance" }).first()).toBeVisible();

  await tabTo(
    page,
    (el) => el.tagName === "SUMMARY" && /^Stage table/.test(el.textContent ?? ""),
    "the stage table",
  );
  await page.keyboard.press("Enter");
  await tabTo(page, (el) => el.textContent === "Keyword rank", "the Keyword rank sort button");
  await page.keyboard.press("Enter");
  await expect(
    chunksPanel(page).getByRole("columnheader", { name: "Keyword rank" }),
  ).toHaveAttribute("aria-sort", "ascending");

  await tabTo(page, (el) => el.textContent === "Re-run with these settings", "Re-run");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/not what the remote pipeline packed/)).toHaveCount(0);
  await expect(slider).toHaveValue("800");
});

test("TC-HYB-024 the new controls are at least 44×44 px with a 3 px focus ring", async ({
  page,
}) => {
  await runRemote(page);
  await chunksPanel(page)
    .getByText(/^Stage table/)
    .click();
  const targets = [
    page.getByRole("spinbutton", { name: "Budget (tokens)" }),
    chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" }),
    chunksPanel(page).getByRole("columnheader", { name: "Tokens" }).getByRole("button"),
    chunksPanel(page).getByText("Provenance").first(),
  ];
  for (const target of targets) {
    const box = (await target.boundingBox())!;
    expect(box.width, String(target)).toBeGreaterThanOrEqual(44);
    expect(box.height, String(target)).toBeGreaterThanOrEqual(44);
    // Keyboard modality first: after a click, script focus on a slider shows no ring by design.
    await page.keyboard.press("Tab");
    await target.focus();
    const ring = await target.evaluate((el) => {
      const style = getComputedStyle(el);
      return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
    });
    expect(ring, String(target)).toEqual({ width: 3, style: "solid" });
  }
});

test("TC-HYB-025 the stage table reflows at 320 px and at 200 % text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await runRemote(page);
  await chunksPanel(page)
    .getByText(/^Stage table/)
    .click();
  const table = chunksPanel(page).getByRole("table", { name: "Every candidate by stage" });
  await expect(table).toBeVisible();
  const layout = await table.evaluate((el) => {
    const cells = [...el.querySelectorAll("tbody td")];
    return {
      stacked: cells.every((td) => getComputedStyle(td).display === "block"),
      labelled: cells.every((td) => (td.getAttribute("data-label") ?? "") !== ""),
      labelShown: getComputedStyle(cells[0]!, "::before").content,
    };
  });
  expect(layout.stacked).toBe(true);
  expect(layout.labelled).toBe(true);
  expect(layout.labelShown).not.toBe("none");
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBeLessThanOrEqual(0);
  expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await overflow()).toBeLessThanOrEqual(0);
  expect(
    await table.evaluate((el) =>
      [...el.querySelectorAll("tbody td")].every((td) => getComputedStyle(td).display === "block"),
    ),
  ).toBe(true);
});

test.describe("TC-HYB-026 glossary, abbreviations, live announcements and reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("defines the terms, expands BM25 and RRF and announces once per settled value", async ({
    page,
  }) => {
    await runRemote(page);
    await page.getByText("Glossary").click();
    const glossary = page.getByRole("region", { name: "Glossary" });
    for (const term of [
      "BM25",
      "RRF",
      "Link boost",
      "Budget",
      "Packed",
      "Dropped",
      "Hybrid retrieval",
      "Relative fused score",
    ]) {
      await expect(
        glossary.getByRole("term").filter({ hasText: new RegExp(`^${term}$`) }),
      ).toHaveCount(1);
    }
    await chunksPanel(page)
      .getByText(/^Stage table/)
      .click();
    await expect(chunksPanel(page).locator("abbr", { hasText: "BM25" }).first()).toHaveAttribute(
      "title",
      "Best Matching 25",
    );
    await expect(chunksPanel(page).locator("abbr", { hasText: "RRF" }).first()).toHaveAttribute(
      "title",
      "Reciprocal rank fusion",
    );
    await expect(
      page.getByRole("spinbutton", { name: "Budget (tokens)" }),
    ).toHaveAccessibleDescription(/tokens the remote pipeline may fill/i);

    const live = chunksPanel(page).locator('[aria-live="polite"]');
    await expect(live).toHaveCount(1);
    await live.evaluate((el) => {
      (window as unknown as { announcements: string[] }).announcements = [];
      new MutationObserver(() =>
        (window as unknown as { announcements: string[] }).announcements.push(el.textContent ?? ""),
      ).observe(el, { childList: true, characterData: true, subtree: true });
    });
    const slider = chunksPanel(page).getByRole("slider", { name: "Budget (tokens)" });
    await slider.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    await expect(live).toHaveText("Budget 850 tokens, 3 chunks packed, 773 tokens used");
    await page.waitForTimeout(1000);
    const announcements = await page.evaluate(
      () => (window as unknown as { announcements: string[] }).announcements,
    );
    expect(announcements.filter((text) => text.trim() !== "")).toEqual([
      "Budget 850 tokens, 3 chunks packed, 773 tokens used",
    ]);

    const moving = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          const s = getComputedStyle(el);
          return (
            s.transitionDuration.split(",").some((d) => parseFloat(d) > 0.01) ||
            (s.animationName !== "none" &&
              s.animationDuration.split(",").some((d) => parseFloat(d) > 0.01))
          );
        })
        .map((el) => el.className || el.tagName),
    );
    expect(moving).toEqual([]);
  });
});
