import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChunksPanel } from "../src/components/ChunksPanel";
import { PromptPanel } from "../src/components/PromptPanel";
import { ResponsePanel } from "../src/components/ResponsePanel";
import { longText, makePayload } from "./fixtures";

describe("TC-UI-008 chunk card shows rank, source, score bar and a 100-char preview", () => {
  it("renders accepted chunks in rank order", () => {
    render(<ChunksPanel payload={makePayload()} />);
    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    expect(first.getByText("#1")).toBeInTheDocument();
    expect(first.getByText("policies/refunds.md")).toBeInTheDocument();
    expect(first.getByText(`${longText.slice(0, 100)}…`)).toBeInTheDocument();
    const bar = first.getByRole("meter", { name: /score/i });
    expect(bar).toHaveAttribute("aria-valuenow", "0.834");
    expect(first.getByText("0.83")).toBeInTheDocument();
  });

  it("counts candidates below the threshold", () => {
    render(<ChunksPanel payload={makePayload()} />);
    expect(screen.getByText(/1 candidate below the 0\.70 threshold/i)).toBeInTheDocument();
  });

  it("shows an empty state before the first run", () => {
    render(<ChunksPanel />);
    expect(screen.getByText(/run a query to see retrieved chunks/i)).toBeInTheDocument();
  });
});

describe("TC-UI-009 expanding a chunk shows full text, raw score and metadata", () => {
  it("reveals details on demand", async () => {
    const user = userEvent.setup();
    render(<ChunksPanel payload={makePayload()} />);
    const card = within(screen.getAllByRole("article")[0]!);
    const toggle = card.getByRole("button", { name: /show details/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(card.getByText(longText)).toBeInTheDocument();
    expect(card.getByText("raw 0.166 (cosine_distance)")).toBeInTheDocument();
    expect(card.getByText('["policy","refund"]')).toBeInTheDocument();
  });
});

describe("TC-UI-010 chunk text is rendered as text, not HTML", () => {
  it("does not create elements from chunk content", () => {
    const payload = makePayload();
    payload.retrievedChunks[0] = {
      ...payload.retrievedChunks[0]!,
      text: '<img src=x onerror="alert(1)"><script>alert(1)</script>',
    };
    const { container } = render(<ChunksPanel payload={payload} />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(screen.getByText(/<img src=x onerror=/)).toBeInTheDocument();
  });
});

describe("TC-UI-012 sectioned prompt colours sections and marks the boundary", () => {
  it("renders every section with its kind and reproduces fullPrompt exactly", () => {
    const payload = makePayload();
    const { container } = render(<PromptPanel payload={payload} />);
    const prompt = container.querySelector("[data-testid=full-prompt]")!;
    expect(prompt.textContent).toBe(payload.prompt.fullPrompt);
    expect(prompt.querySelectorAll('[data-section="system"]').length).toBeGreaterThan(0);
    expect(prompt.querySelectorAll('[data-section="chunks"]')).toHaveLength(1);
    expect(prompt.querySelectorAll('[data-section="query"]')).toHaveLength(1);
    const chunks = [...prompt.querySelectorAll('[data-section="chunk"]')];
    expect(chunks.map((c) => c.getAttribute("data-chunk-id"))).toEqual(["refunds#0", "archive#0"]);
    expect(chunks[0]!.textContent).toMatch(/^\[Source: policies\/refunds\.md\]/);
    expect(prompt.querySelector('[data-boundary="system"]')).toHaveTextContent("[SYSTEM]");
    expect(prompt.querySelector('[data-boundary="user"]')).toHaveTextContent("[USER]");
  });

  it("shows the per-section token breakdown and actual input tokens", () => {
    const payload = makePayload();
    render(<PromptPanel payload={payload} />);
    const { system, chunks, query } = payload.prompt.tokenBreakdown;
    const breakdown = screen.getByLabelText(/token breakdown/i);
    expect(breakdown).toHaveTextContent(`≈${payload.prompt.tokenEstimate} tokens`);
    expect(breakdown).toHaveTextContent(`system ≈${system}`);
    expect(breakdown).toHaveTextContent(`chunks ≈${chunks}`);
    expect(breakdown).toHaveTextContent(`query ≈${query}`);
    expect(breakdown).toHaveTextContent("actual 1,350");
  });
});

describe("TC-UI-013 copy copies the exact fullPrompt", () => {
  it("writes fullPrompt to the clipboard", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const payload = makePayload();
    render(<PromptPanel payload={payload} />);
    await user.click(screen.getByRole("button", { name: /copy prompt/i }));
    expect(writeText).toHaveBeenCalledWith(payload.prompt.fullPrompt);
    expect(await screen.findByRole("button", { name: /copied/i })).toBeInTheDocument();
  });
});

describe("TC-UI-014 response panel shows text, model and usage, or the generation error", () => {
  it("renders the plain response with metadata", () => {
    render(<ResponsePanel payload={makePayload()} />);
    expect(screen.getByText("You have 30 days to return an unused item.")).toBeInTheDocument();
    const meta = screen.getByLabelText(/response details/i);
    expect(meta).toHaveTextContent("claude-sonnet-5-5");
    expect(meta).toHaveTextContent("1,350 in");
    expect(meta).toHaveTextContent("12 out");
    expect(meta).toHaveTextContent("end_turn");
  });

  it("renders a generation error with its hint", () => {
    const payload = makePayload();
    payload.response = {
      ...payload.response,
      text: "",
      error: {
        code: "GENERATION_FAILED",
        message: "ANTHROPIC_API_KEY is not set",
        hint: "Set ANTHROPIC_API_KEY to enable generation.",
      },
    };
    render(<ResponsePanel payload={payload} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("GENERATION_FAILED");
    expect(alert).toHaveTextContent("Set ANTHROPIC_API_KEY to enable generation.");
  });
});
