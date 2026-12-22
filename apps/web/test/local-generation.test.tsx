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
