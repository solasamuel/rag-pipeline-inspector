import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { exportFileName, parseInspectionFile, MAX_IMPORT_BYTES } from "../src/state/transfer";
import { fakeApi, makePayload } from "./fixtures";

const jsonFile = (content: string, name = "inspection.json") =>
  new File([content], name, { type: "application/json" });

beforeEach(() => localStorage.clear());

describe("TC-HIS-007 import rejects invalid files with a reason", () => {
  it("rejects a file that is not JSON", async () => {
    await expect(parseInspectionFile(jsonFile("not json {"))).resolves.toEqual({
      ok: false,
      reason: "The file is not valid JSON.",
    });
  });

  it("rejects JSON that is missing the response", async () => {
    const { response: _response, ...partial } = makePayload();
    const result = await parseInspectionFile(jsonFile(JSON.stringify(partial)));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/^Not an inspection export: response/);
  });

  it("rejects an export from an unsupported schema version", async () => {
    const result = await parseInspectionFile(
      jsonFile(JSON.stringify({ ...makePayload(), schemaVersion: "0" })),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'Unsupported export version "0"; this inspector reads versions "1" and "2".',
    });
  });

  it("rejects a file over the size limit without reading it", async () => {
    const big = new File([new Uint8Array(50 * 1024 * 1024)], "huge.json");
    const text = vi.spyOn(big, "text");
    await expect(parseInspectionFile(big)).resolves.toEqual({
      ok: false,
      reason: `The file is 50.0 MB; the limit is ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`,
    });
    expect(text).not.toHaveBeenCalled();
  });

  it("accepts its own export", async () => {
    const payload = makePayload();
    await expect(parseInspectionFile(jsonFile(JSON.stringify(payload)))).resolves.toEqual({
      ok: true,
      payload,
    });
  });

  it("names exports with a timestamp", () => {
    expect(exportFileName(new Date("2026-11-06T09:05:03Z"))).toBe(
      "rag-inspection-20261106-090503.json",
    );
  });

  it("shows the reason and leaves the current view unchanged", async () => {
    const user = userEvent.setup();
    render(<App api={fakeApi()} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
    const summary = await screen.findByText("How long do I have to return an item?", {
      selector: ".run-summary q",
    });

    const input = screen.getByLabelText("Import inspection JSON");
    await user.upload(input, jsonFile("not json {", "broken.json"));
    const alert = await screen.findByText(/Could not import broken\.json/);
    expect(alert).toHaveTextContent("The file is not valid JSON.");
    expect(summary).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });
});

describe("TC-HIS-006 export and import (component)", () => {
  const created: Blob[] = [];
  beforeEach(() => {
    created.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return "blob:export";
    });
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  it("warns about customer data before downloading the payload", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const user = userEvent.setup();
    render(<App api={fakeApi()} />);
    expect(await screen.findByRole("button", { name: "Export" })).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: /query/i }), "refunds{Enter}");
    await user.click(await screen.findByRole("button", { name: "Export" }));

    const dialog = screen.getByRole("dialog", { name: "Export inspection" });
    expect(dialog).toHaveTextContent(/may contain customer data/i);
    await user.click(within(dialog).getByRole("button", { name: "Download JSON" }));
    expect(click).toHaveBeenCalledOnce();
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toMatch(/^rag-inspection-\d{8}-\d{6}\.json$/);
    expect(JSON.parse(await created[0]!.text())).toEqual(makePayload());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("loads an imported file into the inspector, by picker or by drop", async () => {
    const imported = makePayload({
      id: "imported",
      query: "Imported question?",
      request: { ...makePayload().request, threshold: 0.55 },
    });
    const user = userEvent.setup();
    const query = vi.fn(async () => makePayload());
    render(<App api={fakeApi(query)} />);
    await user.upload(
      await screen.findByLabelText("Import inspection JSON"),
      jsonFile(JSON.stringify(imported)),
    );
    expect(
      await screen.findByText("Imported question?", { selector: ".run-summary q" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: /threshold/i })).toHaveValue(0.55);
    expect(query).not.toHaveBeenCalled();

    const dropped = makePayload({ id: "dropped", query: "Dropped question?" });
    fireEvent.drop(screen.getByRole("main"), {
      dataTransfer: { files: [jsonFile(JSON.stringify(dropped), "dropped.json")] },
    });
    await waitFor(() =>
      expect(
        screen.getByText("Dropped question?", { selector: ".run-summary q" }),
      ).toBeInTheDocument(),
    );
  });
});
