import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { ApiError } from "../src/api/client";
import type { ApiClient } from "../src/api/client";
import { defaults, fakeApi, makePayload } from "./fixtures";

const promptPanel = () => screen.getByRole("region", { name: /injected prompt/i });

async function runOnce(overrides: Partial<ApiClient> = {}) {
  const user = userEvent.setup();
  render(<App api={fakeApi(undefined, overrides)} />);
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
  await within(promptPanel()).findByTestId("full-prompt");
  return user;
}

const deltaText = (exact: number, estimate: number) => {
  const percent = ((exact - estimate) / estimate) * 100;
  return `exact 1,342 (${percent >= 0 ? "+" : ""}${percent.toFixed(1)}% vs estimate)`;
};

describe("TC-PRM-021 'Count exactly' shows Claude's count beside the estimate", () => {
  it("counts the shown prompt and shows the delta against the estimate", async () => {
    const countTokens = vi.fn<ApiClient["countTokens"]>(async () => ({
      inputTokens: 1342,
      model: "claude-sonnet-5-5",
    }));
    const user = await runOnce({ countTokens });
    await user.click(within(promptPanel()).getByRole("button", { name: "Count exactly" }));

    const { prompt } = makePayload();
    expect(countTokens).toHaveBeenCalledOnce();
    expect(countTokens.mock.calls[0]![0]).toEqual({
      system: prompt.systemPrompt,
      user: prompt.userMessage,
      model: "claude-sonnet-5-5",
    });
    expect(
      await within(promptPanel()).findByText(deltaText(1342, prompt.tokenEstimate), {
        exact: false,
      }),
    ).toBeInTheDocument();
  });

  it("drops the exact count when the preview drifts, and counts the preview next time", async () => {
    const countTokens = vi.fn<ApiClient["countTokens"]>(async () => ({
      inputTokens: 1342,
      model: "claude-sonnet-5-5",
    }));
    const user = await runOnce({ countTokens });
    await user.click(within(promptPanel()).getByRole("button", { name: "Count exactly" }));
    await within(promptPanel()).findByText(/exact 1,342/);

    fireEvent.change(screen.getByRole("slider", { name: /threshold/i }), {
      target: { value: "0.5" },
    });
    await waitFor(() =>
      expect(within(promptPanel()).queryByText(/exact 1,342/)).not.toBeInTheDocument(),
    );
    await user.click(within(promptPanel()).getByRole("button", { name: "Count exactly" }));
    expect(countTokens).toHaveBeenCalledTimes(2);
    expect(countTokens.mock.calls[1]![0].system).toContain("Express shipping");
  });

  it("explains a failed count without hiding the estimate", async () => {
    const user = await runOnce({
      countTokens: async () => {
        throw new ApiError({ status: 502, code: "RATE_LIMITED", message: "Claude API error 429" });
      },
    });
    await user.click(within(promptPanel()).getByRole("button", { name: "Count exactly" }));
    expect(
      await within(promptPanel()).findByText(/Exact count failed: Claude API error 429/),
    ).toBeInTheDocument();
    expect(within(promptPanel()).getByLabelText("Token breakdown")).toHaveTextContent(/^≈/);
  });

  it("disables the button with an explanation when no API key is configured", async () => {
    await runOnce({ getDefaults: async () => ({ ...defaults, generationEnabled: false }) });
    const button = within(promptPanel()).getByRole("button", { name: "Count exactly" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", expect.stringMatching(/ANTHROPIC_API_KEY/));
  });
});
