import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload, QueryRequest } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import flatsJson from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { defaults, fakeApi, makePayload } from "./fixtures";

const FLATS = flatsJson as unknown as InspectionPayload;
const LOCAL = "openai-chat:qwen3.5-4b";
const CLAUDE = "claude:claude-sonnet-5-5";

/** A run of the request's model; the prompt is the same unless `prompts` says otherwise. */
function answer(prompts: Record<string, string> = {}, indexVersions: Record<string, string> = {}) {
  return async (request: QueryRequest): Promise<InspectionPayload> => {
    const providerId = request.model ?? CLAUDE;
    const payload = makePayload();
    const fullPrompt = prompts[providerId] ?? payload.prompt.fullPrompt;
    return {
      ...payload,
      request: { ...payload.request, model: providerId },
      prompt: { ...payload.prompt, fullPrompt },
      response: { ...payload.response, text: `Answer from ${providerId}`, model: providerId },
      metadata: {
        ...payload.metadata,
        generation: {
          providerId,
          endpointClass: providerId === LOCAL ? "loopback" : "public",
        },
        ...(indexVersions[providerId]
          ? {
              pipeline: {
                ...FLATS.metadata.pipeline!,
                indexVersion: indexVersions[providerId]!,
              },
            }
          : {}),
      },
    };
  };
}

async function openCompare(respond: ApiClient["query"]) {
  const query = vi.fn<ApiClient["query"]>(respond);
  const api = fakeApi(query, {
    getDefaults: async () => ({ ...defaults, providers: [CLAUDE, LOCAL] }),
  });
  const user = userEvent.setup();
  render(<App api={api} />);
  await user.click(await screen.findByRole("button", { name: "Compare" }));
  const compare = screen.getByRole("region", { name: "Compare" });
  await user.type(within(compare).getByRole("textbox", { name: "Compare query" }), "flats");
  const side = (name: "Left" | "Right") => within(compare).getByRole("group", { name });
  const pick = async (name: "Left" | "Right", provider: string) => {
    const field = within(side(name)).getByRole("combobox", { name: "Generation provider" });
    await user.clear(field);
    await user.type(field, provider);
  };
  return { user, query, compare, side, pick };
}

describe("TC-LGN-025 provider compare runs each side normally and checks the prompts are equal", () => {
  it("sends each side as an ordinary query with its provider id and says only the generator differs", async () => {
    const { user, query, compare, pick } = await openCompare(answer());
    await pick("Left", CLAUDE);
    await pick("Right", LOCAL);
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls.map(([r]) => r.model)).toEqual([CLAUDE, LOCAL]);
    for (const [request] of query.mock.calls) {
      expect(Object.keys(request).sort()).toEqual(
        ["adapterId", "model", "query", "systemPromptTemplate", "threshold", "topK"].sort(),
      );
    }
    expect(
      await within(compare).findByText("Same prompt on both sides — only the generator differs"),
    ).toBeInTheDocument();
  });

  it("says when the prompts differ and does not present the pair as a generator comparison", async () => {
    const { user, compare, pick } = await openCompare(answer({ [LOCAL]: "a different prompt" }));
    await pick("Left", CLAUDE);
    await pick("Right", LOCAL);
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    expect(
      await within(compare).findByText(
        "The two prompts differ, so this is not a comparison of the generators alone.",
      ),
    ).toBeInTheDocument();
    expect(within(compare).queryByText(/only the generator differs/)).not.toBeInTheDocument();
  });

  it("says when the index versions differ and does not present the pair as a generator comparison", async () => {
    const { user, compare, pick } = await openCompare(
      answer({}, { [CLAUDE]: "idx-1", [LOCAL]: "idx-2" }),
    );
    await pick("Left", CLAUDE);
    await pick("Right", LOCAL);
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    expect(await within(compare).findByText(/different index versions/)).toBeInTheDocument();
    expect(within(compare).queryByText(/only the generator differs/)).not.toBeInTheDocument();
  });

  it("omits the model and shows no generator note when no provider is picked", async () => {
    const { user, query, compare } = await openCompare(answer());
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls.every(([r]) => r.model === undefined)).toBe(true);
    await within(compare).findAllByText(`Answer from ${CLAUDE}`);
    expect(within(compare).queryByText(/only the generator differs/)).not.toBeInTheDocument();
  });
});

describe("TC-LGN-026 compare UI picks providers A and B", () => {
  it("offers the configured providers and shows each side's provider id", async () => {
    const { user, compare, side, pick } = await openCompare(answer());
    const field = within(side("Left")).getByRole("combobox", { name: "Generation provider" });
    expect(field).toHaveAccessibleDescription(/empty uses the server's default/);
    const options = [...document.querySelectorAll(`#${field.getAttribute("list")} option`)].map(
      (o) => (o as HTMLOptionElement).value,
    );
    expect(options).toEqual([CLAUDE, LOCAL]);
    await pick("Left", CLAUDE);
    await pick("Right", LOCAL);
    await user.click(within(compare).getByRole("button", { name: "Run both" }));
    const left = await within(compare).findByRole("region", { name: "Left result" });
    const right = within(compare).getByRole("region", { name: "Right result" });
    await within(left).findByText(`Answer from ${CLAUDE}`);
    expect(within(left).getByText(`Generated by ${CLAUDE}`)).toBeInTheDocument();
    expect(within(right).getByText(`Generated by ${LOCAL}`)).toBeInTheDocument();
    expect(
      within(compare).getByText("Same prompt on both sides — only the generator differs"),
    ).toBeInTheDocument();
  });
});
