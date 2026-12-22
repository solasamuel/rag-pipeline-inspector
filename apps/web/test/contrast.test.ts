import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/styles.css"), "utf8");
const root = /:root\s*{([^}]*)}/.exec(css)![1]!;
const token = (name: string) => {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(root)?.[1];
  if (!value) throw new Error(`--${name} is not a 6-digit hex colour in :root`);
  return value;
};

const channel = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("TC-UI-023 colour tokens meet WCAG AAA contrast (1.4.6)", () => {
  const TEXT = ["text", "muted", "accent", "error", "warn"];
  const BACKGROUNDS = [
    "bg",
    "panel",
    "system",
    "chunks",
    "query",
    "error-bg",
    "notice-bg",
    "drift-bg",
    "rejected-bg",
  ];

  it.each(TEXT)("--%s text is at least 7:1 on every background", (name) => {
    for (const background of BACKGROUNDS) {
      expect(
        contrast(token(name), token(background)),
        `${name} on ${background}`,
      ).toBeGreaterThanOrEqual(7);
    }
  });

  it("white text is at least 7:1 on filled accent and muted surfaces", () => {
    expect(contrast("#ffffff", token("accent"))).toBeGreaterThanOrEqual(7);
    expect(contrast("#ffffff", token("muted"))).toBeGreaterThanOrEqual(7);
  });

  it("uses tokens rather than literal colours for text", () => {
    const literalText = [...css.matchAll(/(?<![-\w])color:\s*(#[0-9a-fA-F]{3,6}|white)\b/g)].map(
      (m) => m[0],
    );
    expect(literalText).toEqual([]);
  });
});

describe("TC-HYB-023 graphics of the hybrid views meet 3:1 (1.4.11)", () => {
  // Packed segments and bars (accent), hatched mixed bars (accent on panel), dropped outlines
  // (muted) and the next-in-line outline (error) are drawn on the panel background.
  it.each(["accent", "muted", "error"])("--%s is at least 3:1 against the panel", (name) => {
    expect(contrast(token(name), token("panel"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token(name), token("rejected-bg"))).toBeGreaterThanOrEqual(3);
  });
});
