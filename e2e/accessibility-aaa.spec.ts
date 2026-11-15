import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const panel = (page: Page, name: RegExp) => page.getByRole("region", { name });
const QUERY_URL = /\/query(\/stream)?$/;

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

/** Interactive elements under 44×44 CSS px (2.5.5). Inline targets in a sentence are exempt. */
function smallTargets(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "button, a[href], input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex='-1'])",
      ),
    ]
      .filter((el) => el.offsetParent !== null && !el.hidden)
      .filter((el) => getComputedStyle(el).display !== "inline")
      .map((el) => {
        const r = el.getBoundingClientRect();
        const name = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? "";
        return { name: `${el.tagName.toLowerCase()} "${name}"`, w: r.width, h: r.height };
      })
      .filter((t) => t.w < 44 || t.h < 44)
      .map((t) => `${t.name} ${Math.round(t.w)}×${Math.round(t.h)}`),
  );
}

/** Runs the sample query and waits for attribution. */
async function runSample(page: Page, query = "What value of the Hubble constant should I use?") {
  await page.getByRole("textbox", { name: "Query" }).fill(query);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText(/sentences attributed/)).toBeVisible();
}

/** Visits every UI state once, calling check(label) in each. */
async function eachState(page: Page, check: (label: string) => Promise<void>) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Try a sample query" })).toBeVisible();
  await check("empty");

  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(QUERY_URL, async (route) => {
    await held;
    await route.continue();
  });
  await page
    .getByRole("textbox", { name: "Query" })
    .fill("What value of the Hubble constant should I use?");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(panel(page, /^response$/i)).toHaveAttribute("aria-busy", "true");
  await check("running");
  release();
  await expect(page.getByText(/sentences attributed/)).toBeVisible();
  await page.unroute(QUERY_URL);

  await page.getByRole("button", { name: "Show details" }).first().click();
  await page.getByText(/^Below threshold/).click();
  await check("success");

  await page.getByRole("slider", { name: /threshold/i }).fill("0.5");
  await expect(panel(page, /injected prompt/i).getByRole("status")).toBeVisible();
  await check("drifted");

  await page.getByRole("button", { name: /^History/ }).click();
  await check("history");

  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("dialog", { name: "Export inspection" })).toBeVisible();
  await check("export dialog");
  await page.getByRole("button", { name: "Cancel" }).click();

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
  await check("error");
  await page.unroute(QUERY_URL);

  await page.getByRole("button", { name: "Compare" }).click();
  const compare = page.getByRole("region", { name: "Compare" });
  await compare
    .getByRole("textbox", { name: "Compare query" })
    .fill("What value of the Hubble constant should I use?");
  await compare.getByRole("button", { name: "Run both" }).click();
  await expect(compare.getByRole("status", { name: "Overlap" })).toBeVisible();
  await check("compare");
}

test("TC-UI-023 axe finds no WCAG 2.2 AAA violations in any state", async ({ page }) => {
  const found: string[] = [];
  await eachState(page, async (label) => {
    for (const v of await aaaViolations(page)) found.push(`[${label}] ${v}`);
  });
  expect(found).toEqual([]);
});

test("TC-UI-024 every target is at least 44×44 CSS pixels (2.5.5)", async ({ page }) => {
  const found: string[] = [];
  await eachState(page, async (label) => {
    for (const t of await smallTargets(page)) found.push(`[${label}] ${t}`);
  });
  expect([...new Set(found)]).toEqual([]);
});

test("TC-UI-025 focus indicators are solid, at least 2px and 3:1 against the page (2.4.13)", async ({
  page,
}) => {
  await page.goto("/");
  await runSample(page);
  const failures = new Set<string>();
  const seen = new Set<string>();
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return undefined;
      const parse = (c: string) =>
        c
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number);
      const lum = ([r, g, b]: number[]) =>
        [r!, g!, b!]
          .map((c) => c / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, k) => sum + v * [0.2126, 0.7152, 0.0722][k]!, 0);
      // The surface the ring is drawn on: the nearest ancestor with an opaque background.
      let surface = el.parentElement;
      while (
        surface &&
        /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(surface).backgroundColor)
      )
        surface = surface.parentElement;
      const bg = parse(getComputedStyle(surface ?? document.body).backgroundColor);
      const style = getComputedStyle(el);
      const ring = parse(style.outlineColor);
      const [hi, lo] = [lum(ring), lum(bg)].sort((a, b) => b - a);
      return {
        key: `${el.tagName.toLowerCase()} ${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30)}`,
        solid: style.outlineStyle === "solid",
        width: parseFloat(style.outlineWidth),
        contrast: (hi! + 0.05) / (lo! + 0.05),
      };
    });
    if (!state || seen.has(state.key)) continue;
    seen.add(state.key);
    if (!state.solid || state.width < 2 || state.contrast < 3)
      failures.add(
        `${state.key}: ${state.width}px, ${state.contrast.toFixed(2)}:1, solid=${state.solid}`,
      );
  }
  expect(seen.size).toBeGreaterThan(15);
  expect([...failures]).toEqual([]);
});

test("TC-UI-026 text blocks are readable: line height, line length, no justification, 200% text (1.4.8)", async ({
  page,
}) => {
  await page.goto("/");
  await runSample(page);
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const blocks = document.querySelectorAll<HTMLElement>(
      "p, li, dd, .chunk-preview, .chunk-text, .response-text, .prompt, textarea",
    );
    for (const el of blocks) {
      if (!el.offsetParent || !el.textContent?.trim()) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize);
      const lineHeight = style.lineHeight === "normal" ? 1.2 * size : parseFloat(style.lineHeight);
      const name = `${el.tagName.toLowerCase()}.${el.className || "-"}`;
      if (lineHeight / size < 1.5 - 1e-6)
        out.push(`${name} line-height ${(lineHeight / size).toFixed(2)}`);
      if (style.textAlign === "justify") out.push(`${name} is justified`);
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;visibility:hidden;width:80ch;font:inherit";
      el.appendChild(probe);
      const limit = probe.getBoundingClientRect().width;
      probe.remove();
      // The longest rendered line, not the box: short text in a wide container is fine.
      const range = document.createRange();
      range.selectNodeContents(el);
      const longest = Math.max(0, ...[...range.getClientRects()].map((r) => r.width));
      const lineWidth = el instanceof HTMLTextAreaElement ? 0 : longest;
      if (lineWidth > limit + 1)
        out.push(
          `${name} has a ${Math.round(lineWidth)}px line, over 80ch (${Math.round(limit)}px)`,
        );
    }
    return [...new Set(out)];
  });
  expect(problems).toEqual([]);

  // Text resized to 200% still fits a 1280px window without scrolling sideways.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("TC-UI-027 abbreviations are expanded and a glossary defines the jargon (3.1.3, 3.1.4, 3.3.5)", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("h1 abbr")).toHaveAttribute("title", "Retrieval-augmented generation");

  await page.getByText("Glossary").click();
  const glossary = page.getByRole("region", { name: "Glossary" });
  for (const term of [
    "Chunk",
    "Top K",
    "Threshold",
    "Score",
    "Token",
    "Attribution",
    "Model knowledge",
    "Grounding",
    "Drift",
  ]) {
    await expect(
      glossary.getByRole("term").filter({ hasText: new RegExp(`^${term}$`) }),
    ).toHaveCount(1);
  }

  // The query bar's jargon points at its definition.
  await expect(page.getByRole("spinbutton", { name: "Top K" })).toHaveAccessibleDescription(
    /how many of the best-scoring chunks/i,
  );
  await expect(page.getByRole("spinbutton", { name: "Threshold" })).toHaveAccessibleDescription(
    /minimum score/i,
  );
});

test.describe("TC-UI-028 no motion from interactions when reduced motion is requested (2.3.3)", () => {
  test.use({ reducedMotion: "reduce" });
  test("no transitions or animations run", async ({ page }) => {
    await page.goto("/");
    await runSample(page);
    await page.getByRole("button", { name: "Show details" }).first().click();
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          const s = getComputedStyle(el);
          return (
            s.transitionDuration.split(",").some((d) => parseFloat(d) > 0.01) ||
            (s.animationName !== "none" &&
              s.animationDuration.split(",").some((d) => parseFloat(d) > 0.01)) ||
            s.scrollBehavior === "smooth"
          );
        })
        .map((el) => el.className || el.tagName),
    );
    expect(moving).toEqual([]);
  });
});
