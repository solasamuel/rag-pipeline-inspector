import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PREVIEW_URL } from "../playwright.config";

// Budgets apply to what users run: the production build, served by `vite preview`.
test.use({ baseURL: PREVIEW_URL });

/** A real payload from the server, padded to `candidates` retrieved chunks with spread scores. */
async function syntheticPayload(page: Page, candidates: number) {
  const res = await page.request.post("http://127.0.0.1:3334/query", {
    data: { query: "How do I calibrate the spectrograph?", adapterId: "sample" },
  });
  const payload = await res.json();
  const template = payload.retrievedChunks[0];
  payload.retrievedChunks = Array.from({ length: candidates }, (_, i) => {
    const score = Math.round((0.95 - (i * 0.9) / candidates) * 1000) / 1000;
    return {
      ...template,
      id: `synthetic#${i}`,
      source: `synthetic/doc-${i % 17}.md`,
      text: `${template.text} (variant ${i})`,
      score,
      rawScore: score,
      rank: i + 1,
      rejected: score < payload.request.threshold,
    };
  });
  return payload;
}

async function importPayload(page: Page, payload: unknown, name: string) {
  await page.goto("/");
  await page.getByLabel("Import inspection JSON").setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(payload)),
  });
}

const p95 = (samples: number[]) =>
  [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;

test("TC-PRF-002 threshold slider updates within one frame with 100 candidates", async ({
  page,
}) => {
  await importPayload(page, await syntheticPayload(page, 100), "hundred.json");
  const slider = page.getByRole("slider", { name: /threshold/i });
  await expect(slider).toBeVisible();

  // Each step: set the value, fire input, and time until React has committed the new value text.
  const samples = await slider.evaluate(async (input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const output = input.parentElement!.querySelector("output")!;
    const times: number[] = [];
    for (let step = 0; step < 20; step++) {
      // The slider's step is 0.05: sweep 0.30 → 0.95, then back down to 0.65.
      const next = (step < 14 ? 0.3 + step * 0.05 : 0.95 - (step - 13) * 0.05).toFixed(2);
      const committed = new Promise<number>((resolve) => {
        const observer = new MutationObserver(() => {
          if (output.textContent !== next) return;
          observer.disconnect();
          resolve(performance.now());
        });
        observer.observe(output, { subtree: true, childList: true, characterData: true });
      });
      const start = performance.now();
      setValue.call(input, next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      times.push((await committed) - start);
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    }
    return times;
  });
  expect(samples).toHaveLength(20);
  test.info().annotations.push({ type: "p95 ms", description: p95(samples).toFixed(1) });
  expect(p95(samples), `samples: ${samples.map((s) => s.toFixed(1)).join(", ")}`).toBeLessThan(16);
  // The chunk list followed the slider: at 0.65 the top candidate is still accepted.
  await expect(page.getByRole("region", { name: /retrieved chunks/i })).toContainText(
    "synthetic/doc-0.md",
  );
});

test("TC-PRF-003 template preview updates within 50 ms after the debounce", async ({ page }) => {
  const payload = await syntheticPayload(page, 30);
  payload.request.threshold = 0.66; // 10 of 30 candidates accepted
  for (const c of payload.retrievedChunks) c.rejected = c.score < 0.66;
  expect(payload.retrievedChunks.filter((c: { rejected: boolean }) => !c.rejected)).toHaveLength(
    10,
  );
  await importPayload(page, payload, "ten.json");
  const editor = page.getByRole("textbox", { name: "System prompt template" });
  await expect(editor).toBeVisible();
  const preview = page.getByTestId("full-prompt");

  const samples: number[] = [];
  for (let i = 0; i < 8; i++) {
    const marker = `MARKER-${i}`;
    const latency = await editor.evaluate(
      async (textarea: HTMLTextAreaElement, { marker }) => {
        const prompt = document.querySelector('[data-testid="full-prompt"]')!;
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!;
        const seen = new Promise<number>((resolve) => {
          const observer = new MutationObserver(() => {
            if (prompt.textContent!.includes(marker)) {
              observer.disconnect();
              resolve(performance.now());
            }
          });
          observer.observe(prompt, { subtree: true, childList: true, characterData: true });
        });
        const start = performance.now();
        setValue.call(textarea, `${marker} Answer only from the context.\n\n{{chunks}}`);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        return (await seen) - start;
      },
      { marker },
    );
    samples.push(latency - 100); // the editor's debounce
  }
  await expect(preview).toContainText("MARKER-7");
  test
    .info()
    .annotations.push({ type: "p95 ms after debounce", description: p95(samples).toFixed(1) });
  expect(
    p95(samples),
    `after debounce: ${samples.map((s) => s.toFixed(1)).join(", ")}`,
  ).toBeLessThan(50);
});

test("TC-HYB-029 budget slider re-packs within one frame with 40 candidates", async ({ page }) => {
  // A pipeline payload of 40 fused candidates, produced by the real adapter over the synthetic
  // remote corpus (pnpm fixtures:payloads).
  const payload = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../fixtures/payloads/remote-synthetic-40.json"),
      "utf8",
    ),
  );
  expect(payload.retrievedChunks).toHaveLength(40);
  await importPayload(page, payload, "synthetic-40.json");
  const slider = page.getByRole("slider", { name: "Budget (tokens)" });
  await expect(slider).toBeVisible();

  const samples = await slider.evaluate(async (input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const output = input.parentElement!.querySelector("output")!;
    const times: number[] = [];
    for (let step = 0; step < 20; step++) {
      // Steps of 50 tokens: 1000 → 1700, then back down to 1250.
      const next = String(step < 15 ? 1000 + step * 50 : 1700 - (step - 14) * 50);
      const committed = new Promise<number>((resolve) => {
        const observer = new MutationObserver(() => {
          if (output.textContent !== next) return;
          observer.disconnect();
          resolve(performance.now());
        });
        observer.observe(output, { subtree: true, childList: true, characterData: true });
      });
      const start = performance.now();
      setValue.call(input, next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      times.push((await committed) - start);
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    }
    return times;
  });
  expect(samples).toHaveLength(20);
  test.info().annotations.push({ type: "p95 ms", description: p95(samples).toFixed(1) });
  expect(p95(samples), `samples: ${samples.map((s) => s.toFixed(1)).join(", ")}`).toBeLessThan(16);
  await expect(page.getByRole("list", { name: "Packing meter" })).toBeVisible();
});
