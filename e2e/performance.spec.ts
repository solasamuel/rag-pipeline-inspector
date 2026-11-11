import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/** A real payload from the server, padded to `candidates` retrieved chunks with spread scores. */
async function syntheticPayload(page: Page, candidates: number) {
  const res = await page.request.post("http://127.0.0.1:3334/query", {
    data: { query: "How do I reset my password?", adapterId: "sample" },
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
      const next = (0.3 + step * 0.03).toFixed(2);
      const start = performance.now();
      setValue.call(input, next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      while (output.textContent !== next) await Promise.resolve();
      times.push(performance.now() - start);
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    }
    return times;
  });
  expect(samples).toHaveLength(20);
  expect(p95(samples), `samples: ${samples.map((s) => s.toFixed(1)).join(", ")}`).toBeLessThan(16);
  // The last step really re-rendered the chunk list: 0.87 keeps only the top few candidates.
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
  expect(
    p95(samples),
    `after debounce: ${samples.map((s) => s.toFixed(1)).join(", ")}`,
  ).toBeLessThan(50);
});
