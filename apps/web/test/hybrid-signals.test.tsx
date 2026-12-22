import { render, screen, within } from "@testing-library/react";
import type { InspectionPayload } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import { ChunksPanel } from "../src/components/ChunksPanel";

const FLATS = flatsJson as unknown as InspectionPayload;

describe("TC-HYB-023 decisions and list membership are not conveyed by colour alone", () => {
  // jsdom applies no stylesheet: what is asserted here is what remains without colour.
  it("names every state in text", () => {
    const { container } = render(<ChunksPanel payload={structuredClone(FLATS)} />);
    const panel = screen.getByRole("region", { name: /retrieved chunks/i });

    const packed = container.querySelector<HTMLElement>(
      'article[data-chunk-id="c-calib-overview"]',
    )!;
    expect(within(packed).getByText("Packed")).toBeInTheDocument();

    const exposure = container.querySelector<HTMLElement>(
      'li[data-chunk-id="c-calib-flats-exposure"]',
    )!;
    expect(within(exposure).getByText("Dropped — over budget")).toBeInTheDocument();
    expect(exposure).toHaveTextContent("next in line");

    const lamps = container.querySelector<HTMLElement>('li[data-chunk-id="c-calib-flats-lamps"]')!;
    expect(within(lamps).getByText("Keyword only")).toBeInTheDocument();
    expect(within(lamps).getByText("Dropped — over budget")).toBeInTheDocument();

    // Meter segments and histogram bars carry their state in their names.
    const segments = within(screen.getByRole("list", { name: "Packing meter" })).getAllByRole(
      "listitem",
    );
    expect(segments.map((s) => s.getAttribute("aria-label"))).toEqual([
      "[1] notes/calibration.md: 180 tokens",
      "[2] instruments/camera.md: 150 tokens",
      "[3] notes/calibration.md: 140 tokens",
      "[4] notes/calibration.md: 120 tokens",
    ]);
    expect(within(panel).getByText(/next in line needs 173 more tokens/)).toBeInTheDocument();
    const bars = within(
      screen.getByRole("list", { name: "Relative fused score distribution" }),
    ).getAllByRole("listitem");
    expect(bars.at(-1)).toHaveAttribute("aria-label", "0.9–1.0: 5 chunks, 4 packed");
  });
});
