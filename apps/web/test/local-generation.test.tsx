import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { ResponsePanel } from "../src/components/ResponsePanel";
import { PromptPanel } from "../src/components/PromptPanel";
import { defaults, fakeApi, makePayload } from "./fixtures";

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

const SMALL_MODEL_WARNING =
  "Attribution pass 2 was produced by a local model and may be unreliable";

function withLlmPass(llmPass: "auto" | "always" | "never", warnings: string[] = []) {
  const payload = chatPayload();
  return {
    ...payload,
    request: { ...payload.request, attribution: { enabled: true, llmPass } },
    metadata: { ...payload.metadata, warnings },
  };
}

describe("TC-LGN-019 Panel 3 toggles attribution pass 2 for a non-Claude provider", () => {
  it("shows the toggle off when the run used llmPass never, and turns it on", async () => {
    const onLlmPassChange = vi.fn();
    render(<ResponsePanel payload={withLlmPass("never")} onLlmPassChange={onLlmPassChange} />);
    const toggle = screen.getByRole("checkbox", { name: /Attribution pass 2/ });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/off by default for local models/);
    await userEvent.setup().click(toggle);
    expect(onLlmPassChange).toHaveBeenCalledWith("always");
  });

  it("offers no toggle for a Claude run", () => {
    render(<ResponsePanel payload={makePayload()} onLlmPassChange={() => {}} />);
    expect(screen.queryByRole("checkbox", { name: /Attribution pass 2/ })).not.toBeInTheDocument();
  });

  it("sends llmPass always on the next run once the toggle is on", async () => {
    const query = vi.fn<ApiClient["query"]>(async () => withLlmPass("never"));
    render(<App api={fakeApi(query)} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: /query/i }), "flats{Enter}");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    expect(query.mock.calls[0]![0].attribution).toBeUndefined();
    await user.click(await screen.findByRole("checkbox", { name: /Attribution pass 2/ }));
    await user.click(screen.getByRole("button", { name: /^run$/i }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1]![0].attribution).toEqual({ enabled: true, llmPass: "always" });
  });
});

describe("TC-LGN-018 the disclaimer says a local model produced pass 2", () => {
  it("strengthens the disclaimer when the small-model warning is present", () => {
    const payload = withLlmPass("always", [SMALL_MODEL_WARNING]);
    const text = payload.response.text;
    payload.response = {
      ...payload.response,
      attributionStatus: "complete",
      attribution: [
        {
          sentence: text,
          sentenceIndex: 0,
          start: 0,
          end: text.length,
          chunkIndex: 0,
          chunkId: payload.prompt.includedChunkIds[0]!,
          method: "llm",
          confidence: 0.6,
        },
      ],
    };
    render(<ResponsePanel payload={payload} />);
    expect(
      screen.getByText(
        "Attribution is approximate — LLMs paraphrase and combine sources. Pass 2 was produced by a local model and may be unreliable.",
      ),
    ).toBeInTheDocument();
  });
});

describe("TC-LGN-029 glossary terms and the local-only indicator", () => {
  it("defines generation provider, local-only mode and chat-template boundary", async () => {
    const { GLOSSARY } = await import("../src/components/Glossary");
    for (const term of ["Generation provider", "Local-only mode", "Chat-template boundary"]) {
      expect(GLOSSARY.map((g) => g.term)).toContain(term);
    }
  });

  it("links the chat-template note and the provider field to their definitions", async () => {
    render(<PromptPanel payload={chatPayload()} />);
    expect(
      screen.getByRole("note", { name: "Chat-template boundary" }),
    ).toHaveAccessibleDescription(/chat template/);
  });

  it("shows a text indicator in the header when the server is in local-only mode", async () => {
    render(
      <App
        api={fakeApi(undefined, { getDefaults: async () => ({ ...defaults, localOnly: true }) })}
      />,
    );
    expect(await screen.findByRole("status", { name: "Local-only mode" })).toHaveTextContent(
      "Local-only mode: nothing is sent to a public endpoint",
    );
  });

  it("shows no indicator otherwise", async () => {
    render(<App api={fakeApi()} />);
    await screen.findByRole("textbox", { name: /query/i });
    expect(screen.queryByRole("status", { name: "Local-only mode" })).not.toBeInTheDocument();
  });
});
