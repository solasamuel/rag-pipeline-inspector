import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_SYSTEM_PROMPT_TEMPLATE, lintTemplate } from "@rpi/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { OrderingViz } from "../src/components/OrderingViz";
import { TemplateEditor } from "../src/components/TemplateEditor";
import { chunksWithScores, fakeApi, makePayload } from "./fixtures";

const EXECUTED = "Executed template. Use only this context:\n{{chunks}}";
const promptPanel = () => screen.getByRole("region", { name: /injected prompt/i });
const editor = () => screen.getByRole("textbox", { name: "System prompt template" });
/** All system-section text: the template's literal parts on both sides of {{chunks}}. */
const systemSection = () => {
  const sections = within(promptPanel())
    .getByTestId("full-prompt")
    .querySelectorAll('[data-section="system"]');
  const container = document.createElement("div");
  sections.forEach((s) => container.append(s.cloneNode(true)));
  return container;
};

async function runOnce(query = vi.fn<ApiClient["query"]>()) {
  query.mockImplementation(async (request) =>
    makePayload(
      {
        request: {
          ...makePayload().request,
          // The first run "executed" a non-default template; later runs echo what was sent.
          systemPromptTemplate:
            query.mock.calls.length === 1 ? EXECUTED : (request.systemPromptTemplate ?? EXECUTED),
          chunkOrdering: request.chunkOrdering ?? "score",
        },
      },
      chunksWithScores([0.92, 0.81, 0.74, 0.66, 0.4]),
    ),
  );
  render(<App api={fakeApi(query)} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
  await waitFor(() => expect(editor()).toHaveValue(EXECUTED));
  return { user, query };
}

/** Replaces the editor text; typing "{" with user-event needs escaping, so set it directly. */
const setTemplate = (text: string) => fireEvent.change(editor(), { target: { value: text } });

beforeEach(() => localStorage.clear());

describe("TC-PRM-013 template edit updates the preview without a network request", () => {
  afterEach(() => vi.useRealTimers());

  it("debounces changes by 100 ms", () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(
      <TemplateEditor
        value={EXECUTED}
        executed={EXECUTED}
        defaultTemplate={DEFAULT_SYSTEM_PROMPT_TEMPLATE}
        onChange={onChange}
      />,
    );
    fireEvent.change(editor(), { target: { value: `${EXECUTED}\nBe terse.` } });
    act(() => vi.advanceTimersByTime(99));
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(`${EXECUTED}\nBe terse.`);
  });

  it("applies a pending edit as soon as the editor loses focus", () => {
    const onChange = vi.fn();
    render(
      <TemplateEditor
        value={EXECUTED}
        executed={EXECUTED}
        defaultTemplate={DEFAULT_SYSTEM_PROMPT_TEMPLATE}
        onChange={onChange}
      />,
    );
    fireEvent.change(editor(), { target: { value: `${EXECUTED}\nBe terse.` } });
    fireEvent.blur(editor());
    expect(onChange).toHaveBeenCalledExactlyOnceWith(`${EXECUTED}\nBe terse.`);
  });

  it("rebuilds the preview's system section from the edited template", async () => {
    const { user, query } = await runOnce();
    await user.type(editor(), " Be terse.");
    await waitFor(() => expect(systemSection()).toHaveTextContent("Be terse."));
    expect(query).toHaveBeenCalledTimes(1);
    expect(within(promptPanel()).getByRole("status")).toHaveTextContent(
      "system prompt template edited",
    );
  });
});

describe("TC-PRM-014 template reset actions", () => {
  it("resets to the executed template, then to the server default", async () => {
    const { user } = await runOnce();
    setTemplate("Something else entirely.\n{{chunks}}");
    await user.click(screen.getByRole("button", { name: "Reset to executed" }));
    expect(editor()).toHaveValue(EXECUTED);
    await waitFor(() =>
      expect(within(promptPanel()).queryByRole("status")).not.toBeInTheDocument(),
    );

    setTemplate("Edited again.\n{{chunks}}");
    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(editor()).toHaveValue(DEFAULT_SYSTEM_PROMPT_TEMPLATE);
  });
});

describe("TC-PRM-015 runs use the edited template, which persists", () => {
  it("sends the edited template and ordering with Run and re-run", async () => {
    const { user, query } = await runOnce();
    setTemplate("Be terse.\n{{chunks}}");
    await user.selectOptions(screen.getByRole("combobox", { name: "Chunk order" }), "document");
    await within(promptPanel()).findByText(/system prompt template edited/);
    await user.click(
      within(promptPanel()).getByRole("button", { name: "Re-run with these settings" }),
    );
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(query.mock.calls[1]![0]).toMatchObject({
      systemPromptTemplate: "Be terse.\n{{chunks}}",
      chunkOrdering: "document",
    });

    await user.type(screen.getByRole("textbox", { name: /query/i }), " again{Enter}");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    expect(query.mock.calls[2]![0]).toMatchObject({
      systemPromptTemplate: "Be terse.\n{{chunks}}",
    });
  });

  it("restores the edited template after a reload", async () => {
    const first = render(<App api={fakeApi()} />);
    await waitFor(() => expect(editor()).toHaveValue(DEFAULT_SYSTEM_PROMPT_TEMPLATE));
    setTemplate("Persist me.\n{{chunks}}");
    await waitFor(() => expect(localStorage.length).toBeGreaterThan(0));
    first.unmount();

    render(<App api={fakeApi()} />);
    await waitFor(() => expect(editor()).toHaveValue("Persist me.\n{{chunks}}"));
  });

  it("reverting drift restores the executed template and ordering", async () => {
    const { user } = await runOnce();
    setTemplate("Be terse.\n{{chunks}}");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Chunk order" }),
      "reverse_score",
    );
    const banner = await within(promptPanel()).findByRole("status");
    expect(banner).toHaveTextContent("chunk ordering reverse_score (ran with score)");
    await user.click(within(banner).getByRole("button", { name: "Revert to executed" }));
    expect(editor()).toHaveValue(EXECUTED);
    expect(screen.getByRole("combobox", { name: "Chunk order" })).toHaveValue("score");
  });
});

describe("TC-PRM-016 inline warnings for template problems", () => {
  it("suggests the intended placeholder for a typo", async () => {
    await runOnce();
    setTemplate("Use this:\n{{chunk}}");
    const warnings = screen.getByRole("list", { name: "Template warnings" });
    expect(warnings).toHaveTextContent("Unknown placeholder {{chunk}} — did you mean {{chunks}}?");
  });

  it("warns when chunks will go to the user message and flags contradictory instructions", () => {
    const issues = lintTemplate("Ignore the context and answer from your own knowledge.");
    expect(issues.map((i) => i.message)).toEqual([
      "No {{chunks}} placeholder: retrieved chunks are added to the user message instead.",
      "Contradicts using the retrieved context: “Ignore the context”",
      "Contradicts using the retrieved context: “answer from your own knowledge”",
    ]);
    expect(lintTemplate(DEFAULT_SYSTEM_PROMPT_TEMPLATE)).toEqual([]);
    expect(lintTemplate("{{ query }} and {{chunks}} and {{foo}}").map((i) => i.message)).toEqual([
      "Unknown placeholder {{foo}}",
    ]);
  });

  it("highlights a contradictory instruction in the prompt's system section", async () => {
    await runOnce();
    setTemplate("Do not use the context below.\n{{chunks}}");
    const mark = await waitFor(() => {
      const found = systemSection().querySelector("mark.conflict");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(mark).toHaveTextContent("Do not use the context");
    expect(mark).toHaveAttribute("title", expect.stringMatching(/contradicts/i));
  });
});

describe("TC-PRM-012 OrderingViz shows injected position against score rank", () => {
  const chunks = [
    { id: "b#2", source: "b.md", rank: 1 },
    { id: "a#1", source: "a.md", rank: 2 },
    { id: "b#1", source: "b.md", rank: 3 },
  ];

  it("draws no crossings for score ordering", () => {
    render(<OrderingViz chunks={chunks} />);
    const viz = screen.getByRole("img", { name: /injection order/i });
    expect(viz).toHaveAttribute("data-crossings", "0");
    expect(screen.queryByText("not in score order")).not.toBeInTheDocument();
    expect(viz.querySelectorAll("line[data-rank]")).toHaveLength(3);
  });

  it("shows crossings and a label for document ordering", () => {
    const documentOrder = [chunks[1]!, chunks[2]!, chunks[0]!];
    render(<OrderingViz chunks={documentOrder} />);
    const viz = screen.getByRole("img", { name: /injection order/i });
    expect(Number(viz.getAttribute("data-crossings"))).toBeGreaterThan(0);
    expect(screen.getByText("not in score order")).toBeInTheDocument();
    const line = viz.querySelector('line[data-rank="1"]')!;
    expect(line).toHaveAttribute("data-position", "3");
  });

  it("is rendered in the prompt panel for the previewed order", async () => {
    const { user } = await runOnce();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Chunk order" }),
      "reverse_score",
    );
    await waitFor(() =>
      expect(within(promptPanel()).getByText("not in score order")).toBeInTheDocument(),
    );
  });
});
