import { render, screen } from "@testing-library/react";
import type { InspectionPayload } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import { PromptPanel } from "../src/components/PromptPanel";
import { makePayload } from "./fixtures";

const NOTE =
  "This is the JSON sent to the server. The server applies its own chat template before tokenising; the inspector does not see the final token string.";

function chatPayload(): InspectionPayload {
  const payload = makePayload();
  return {
    ...payload,
    request: { ...payload.request, model: "openai-chat:qwen3.5-4b" },
    metadata: {
      ...payload.metadata,
      generation: { providerId: "openai-chat:qwen3.5-4b", endpointClass: "loopback" },
    },
  };
}

const exactCount = { onCount: () => {}, counting: false };

describe("TC-LGN-012 PromptPanel states the chat-template boundary", () => {
  it("says the server applies its own chat template for an openai-chat run", () => {
    render(<PromptPanel payload={chatPayload()} exactCount={exactCount} />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("claims no token-level fidelity: Claude's exact count is not offered", () => {
    render(<PromptPanel payload={chatPayload()} exactCount={exactCount} />);
    expect(screen.queryByRole("button", { name: "Count exactly" })).not.toBeInTheDocument();
    expect(screen.queryByText(/exact prompt sent/i)).not.toBeInTheDocument();
  });

  it("reads the provider from the request while metadata.generation is not yet known", () => {
    const payload = chatPayload();
    delete payload.metadata.generation;
    render(<PromptPanel payload={payload} />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("shows no note and keeps Count exactly for a Claude run", () => {
    render(<PromptPanel payload={makePayload()} exactCount={exactCount} />);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Count exactly" })).toBeInTheDocument();
  });
});

function withTokens(
  promptTokens: { tokens: number; source: "provider-tokeniser" | "estimate"; exact: boolean },
  contextWindow?: { tokens: number; source: "props" | "config" },
): InspectionPayload {
  const payload = chatPayload();
  return {
    ...payload,
    metadata: {
      ...payload.metadata,
      generation: {
        providerId: "openai-chat:qwen3.5-4b",
        endpointClass: "loopback",
        promptTokens,
        ...(contextWindow ? { contextWindow } : {}),
      },
    },
  };
}

describe("TC-LGN-013 the provider tokeniser's count is labelled with its source", () => {
  it("shows the server's count and says the chat template's own tokens are not included", () => {
    render(
      <PromptPanel
        payload={withTokens({ tokens: 812, source: "provider-tokeniser", exact: false })}
      />,
    );
    expect(
      screen.getByText(
        "812 tokens by the server's tokeniser, not counting the tokens its chat template adds",
      ),
    ).toBeInTheDocument();
  });
});

describe("TC-LGN-014 context window read from /props n_ctx", () => {
  it("measures the gauge against n_ctx, not the static map, and names the source", () => {
    render(
      <PromptPanel
        payload={withTokens(
          { tokens: 812, source: "provider-tokeniser", exact: false },
          { tokens: 8192, source: "props" },
        )}
      />,
    );
    const gauge = screen.getByRole("meter", { name: "Context window" });
    expect(gauge).toHaveAttribute("aria-valuemax", "8192");
    expect(gauge).toHaveAttribute("aria-valuenow", "812");
    expect(
      screen.getByText(/10% of the 8,192-token context window \(from the server\)/),
    ).toBeInTheDocument();
  });
});

describe("TC-LGN-015 fallback to the estimate is labelled", () => {
  it("labels an estimate '≈ server tokeniser unavailable' and uses the configured window", () => {
    render(
      <PromptPanel
        payload={withTokens(
          { tokens: 900, source: "estimate", exact: false },
          { tokens: 4096, source: "config" },
        )}
      />,
    );
    expect(screen.getByText("≈900 tokens · server tokeniser unavailable")).toBeInTheDocument();
    expect(
      screen.getByText(/of the 4,096-token context window \(from configuration\)/),
    ).toBeInTheDocument();
  });
});
