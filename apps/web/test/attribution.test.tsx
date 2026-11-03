import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Attribution, InspectionPayload } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import { ATTRIBUTION_PALETTE, MAX_TINT, colourFor } from "../src/attribution-palette";
import { ResponsePanel } from "../src/components/ResponsePanel";
import { fakeApi, makePayload } from "./fixtures";

const TEXT = "Refunds take 30 days.  Items must be unused.\nI hope that helps!";
// Sentence offsets into TEXT; the double space and newline between them must survive.
const S = [
  { sentence: "Refunds take 30 days.", start: 0, end: 21 },
  { sentence: "Items must be unused.", start: 23, end: 44 },
  { sentence: "I hope that helps!", start: 45, end: 63 },
];

function attributed(
  overrides: Partial<InspectionPayload["response"]> = {},
  rows: [chunkIndex: number | null, method: Attribution["method"], confidence: number][] = [
    [0, "substring", 1],
    [1, "llm", 0.3],
    [null, "none", 0],
  ],
): InspectionPayload {
  const payload = makePayload();
  const ids = payload.prompt.includedChunkIds; // ["refunds#0", "archive#0"]
  return {
    ...payload,
    response: {
      ...payload.response,
      text: TEXT,
      attributionStatus: "complete",
      attribution: rows.map(([chunkIndex, method, confidence], i) => ({
        ...S[i]!,
        sentenceIndex: i,
        chunkIndex,
        chunkId: chunkIndex === null ? null : ids[chunkIndex]!,
        method,
        confidence,
        ...(method === "substring" ? { matchedSpan: "Refunds take 30 days" } : {}),
      })),
      ...overrides,
    },
  };
}

/** The sentence element (its text plus any chunk badge). */
const sentence = (text: string) => {
  const found = [...document.querySelectorAll<HTMLElement>("[data-sentence-index]")].find((el) =>
    el.textContent!.startsWith(text),
  );
  if (!found) throw new Error(`No sentence starting "${text}"`);
  return found;
};

describe("TC-UI-015 attributed text colours sentences by chunk with confidence opacity", () => {
  it("colours, fades and greys sentences, preserving the whitespace between them", () => {
    render(<ResponsePanel payload={attributed()} />);
    const s1 = sentence("Refunds take 30 days.");
    expect(s1).toHaveAttribute("data-chunk-index", "0");
    expect(s1).toHaveAttribute("data-opacity", "1");
    expect(s1.style.getPropertyValue("--attribution-colour")).toBe(colourFor(0));

    const s2 = sentence("Items must be unused.");
    expect(s2).toHaveAttribute("data-chunk-index", "1");
    expect(s2).toHaveAttribute("data-opacity", "0.545");
    expect(s2.style.getPropertyValue("--attribution-colour")).toBe(colourFor(1));

    const s3 = sentence("I hope that helps!");
    expect(s3).toHaveClass("model-knowledge");
    expect(s3).not.toHaveAttribute("data-chunk-index");
    expect(s3.style.getPropertyValue("--attribution-colour")).toBe("");

    const text = screen.getByTestId("response-text");
    expect(text.textContent).toBe(
      TEXT.replace("days.", "days.[1]").replace("unused.", "unused.[2]"),
    );
  });

  it("renders plain text when attribution was skipped", () => {
    render(<ResponsePanel payload={makePayload()} />);
    expect(screen.getByTestId("response-text")).toHaveTextContent(
      "You have 30 days to return an unused item.",
    );
    expect(document.querySelector("[data-sentence-index]")).toBeNull();
    expect(screen.queryByText(/attribution is approximate/i)).not.toBeInTheDocument();
  });
});

describe("TC-UI-016 attribution tooltip shows source, method and confidence", () => {
  it("shows on hover and on keyboard focus", async () => {
    const user = userEvent.setup();
    render(<ResponsePanel payload={attributed()} />);
    await user.hover(sentence("Refunds take 30 days."));
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "policies/refunds.md · direct quote · high confidence",
    );

    await user.unhover(sentence("Refunds take 30 days."));
    await user.tab();
    await user.tab();
    expect(sentence("Items must be unused.")).toHaveFocus();
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "archive/refunds-2023.md · inferred by Claude · low confidence",
    );

    await user.tab();
    expect(screen.getByRole("tooltip")).toHaveTextContent("Not found in the retrieved chunks");
  });

  it("highlights the chunk in Panel 1 while a sentence is hovered", async () => {
    const user = userEvent.setup();
    render(<App api={fakeApi(async () => attributed())} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
    const chunks = screen.getByRole("region", { name: /retrieved chunks/i });
    const card = await waitFor(() => chunks.querySelector('[data-chunk-id="archive#0"]')!);
    expect(card).not.toHaveAttribute("data-highlighted");
    await user.hover(sentence("Items must be unused."));
    expect(card).toHaveAttribute("data-highlighted", "true");
    await user.unhover(sentence("Items must be unused."));
    expect(card).not.toHaveAttribute("data-highlighted");
    // Panel 1 shows the same badge number as the sentence.
    expect(within(card as HTMLElement).getByText("[2]")).toBeInTheDocument();
  });
});

describe("TC-UI-017 colour is not the only attribution signal", () => {
  it("names the chunk number and method on each sentence", () => {
    render(<ResponsePanel payload={attributed()} />);
    const s1 = sentence("Refunds take 30 days.");
    expect(within(s1).getByText("[1]")).toHaveClass("chunk-badge");
    expect(s1).toHaveAccessibleDescription("policies/refunds.md · direct quote · high confidence");
    expect(s1).toHaveAttribute("data-method", "substring");
    expect(sentence("Items must be unused.")).toHaveAttribute("data-method", "llm");
  });

  it("keeps the palette distinct under protan, deutan and tritan simulation", () => {
    // Machado et al. (2009) full-severity matrices, in linear RGB; distance is CIE76 ΔE in Lab.
    const matrices = {
      protan: [
        0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998,
      ],
      deutan: [
        0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881,
      ],
      tritan: [
        1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039,
      ],
    };
    const linear = (hex: string) =>
      [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
    const toLab = ([r, g, b]: number[]) => {
      const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const x = f((0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047);
      const y = f(0.2126 * r! + 0.7152 * g! + 0.0722 * b!);
      const z = f((0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883);
      return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
    };
    expect(ATTRIBUTION_PALETTE.length).toBeGreaterThanOrEqual(6);
    for (const m of Object.values(matrices)) {
      const labs = ATTRIBUTION_PALETTE.map((hex) => {
        const [r, g, b] = linear(hex);
        const sim = [0, 3, 6].map((o) =>
          Math.min(1, Math.max(0, m[o]! * r! + m[o + 1]! * g! + m[o + 2]! * b!)),
        );
        return toLab(sim);
      });
      for (let i = 0; i < labs.length; i++)
        for (let j = i + 1; j < labs.length; j++)
          expect(Math.hypot(...labs[i]!.map((v, k) => v - labs[j]![k]!))).toBeGreaterThanOrEqual(
            15,
          );
    }
  });
});

describe("TC-UI-017 attributed text keeps WCAG AA contrast", () => {
  it("body text stays above 4.5:1 on the strongest tint of every palette colour", () => {
    const channel = (c: number) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: number[]) =>
      0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const text = luminance(rgb("#1f2328"));
    for (const colour of ATTRIBUTION_PALETTE) {
      // color-mix(in srgb, colour MAX_TINT, white)
      const mixed = rgb(colour).map((c) => c * MAX_TINT + 255 * (1 - MAX_TINT));
      expect((luminance(mixed) + 0.05) / (text + 0.05), colour).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("TC-UI-018 partial and failed attribution status", () => {
  it("explains a partial result", () => {
    render(<ResponsePanel payload={attributed({ attributionStatus: "partial" })} />);
    expect(
      screen.getByText(
        "Attribution incomplete — Claude pass unavailable; showing direct quotes only",
      ),
    ).toBeInTheDocument();
  });

  it("explains a failed result", () => {
    render(<ResponsePanel payload={attributed({ attributionStatus: "failed" })} />);
    expect(screen.getByText(/Attribution failed/)).toBeInTheDocument();
  });
});

describe("TC-UI-019 disclaimer and summary are always visible with attribution", () => {
  it("shows the approximate-attribution note and the summary line", () => {
    const rows: [number | null, Attribution["method"], number][] = [
      [0, "substring", 1],
      [1, "llm", 0.6],
      [null, "none", 0],
    ];
    render(<ResponsePanel payload={attributed({}, rows)} />);
    expect(
      screen.getByText("Attribution is approximate — LLMs paraphrase and combine sources."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("2/3 sentences attributed · 1 from model knowledge"),
    ).toBeInTheDocument();
    const legend = screen.getByRole("list", { name: "Attribution legend" });
    expect(legend).toHaveTextContent("[1] policies/refunds.md · 1");
    expect(legend).toHaveTextContent("[2] archive/refunds-2023.md · 1");
    expect(legend).toHaveTextContent("model knowledge · 1");
  });

  it("flags low grounding when most sentences come from model knowledge", () => {
    const rows: [number | null, Attribution["method"], number][] = [
      [null, "none", 0],
      [null, "none", 0],
      [0, "llm", 0.3],
    ];
    render(<ResponsePanel payload={attributed({}, rows)} />);
    expect(
      screen.getByText("1/3 sentences attributed · 2 from model knowledge"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Low grounding/)).toBeInTheDocument();
  });

  it("palette colours repeat beyond the palette size", () => {
    expect(colourFor(ATTRIBUTION_PALETTE.length)).toBe(colourFor(0));
  });
});
