import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectionPayload } from "@rpi/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { ApiClient } from "../src/api/client";
import { HISTORY_KEY, createHistoryStore } from "../src/state/history";
import { fakeApi, makePayload } from "./fixtures";

/** In-memory Storage; `limit` makes setItem throw QuotaExceededError above that many characters. */
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  constructor(private readonly limit = Infinity) {}
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    if (value.length > this.limit) throw new DOMException("Storage full", "QuotaExceededError");
    this.items.set(key, value);
  }
}

const payload = (n: number, extra: Partial<InspectionPayload> = {}) =>
  makePayload({ id: `p${n}`, query: `query ${n}`, ...extra });
const ids = (entries: { payload: InspectionPayload }[]) => entries.map((e) => e.payload.id);

describe("TC-HIS-001 history keeps the last 10 with FIFO eviction and a size guard", () => {
  it("evicts the oldest entries beyond 10, newest first", () => {
    const store = createHistoryStore({ storage: new MemoryStorage() });
    let result = store.add(payload(1));
    for (let n = 2; n <= 12; n++) result = store.add(payload(n));
    expect(ids(result.entries)).toEqual([
      "p12",
      "p11",
      "p10",
      "p9",
      "p8",
      "p7",
      "p6",
      "p5",
      "p4",
      "p3",
    ]);
    expect(ids(store.load().entries)).toEqual(ids(result.entries));
  });

  it("evicts the oldest entries until the saved history fits the size limit", () => {
    const storage = new MemoryStorage();
    const one = JSON.stringify(payload(1)).length;
    const store = createHistoryStore({ storage, maxBytes: Math.floor(one * 3.5) });
    for (let n = 1; n <= 5; n++) store.add(payload(n));
    expect(ids(store.load().entries)).toEqual(["p5", "p4", "p3"]);
    expect(storage.getItem(HISTORY_KEY)!.length).toBeLessThanOrEqual(Math.floor(one * 3.5));
  });

  it("skips a single inspection larger than the limit and keeps the rest", () => {
    const store = createHistoryStore({ storage: new MemoryStorage(), maxBytes: 20_000 });
    store.add(payload(1));
    const huge = payload(2, { query: "x".repeat(30_000) });
    const result = store.add(huge);
    expect(result.notice).toMatch(/too large/i);
    expect(ids(result.entries)).toEqual(["p1"]);
  });

  it("evicts older entries when the browser reports QuotaExceededError", () => {
    const one = JSON.stringify(payload(1)).length;
    const store = createHistoryStore({ storage: new MemoryStorage(one * 2.5) });
    for (let n = 1; n <= 4; n++) store.add(payload(n));
    expect(ids(store.load().entries)).toEqual(["p4", "p3"]);
  });

  it("gives a notice instead of failing when nothing can be saved", () => {
    const store = createHistoryStore({ storage: new MemoryStorage(10) });
    const result = store.add(payload(1));
    expect(result.notice).toMatch(/storage is full/i);
    expect(result.entries).toEqual([]);
  });

  it("works without localStorage at all", () => {
    const store = createHistoryStore({ storage: undefined });
    expect(store.add(payload(1)).notice).toMatch(/not available/i);
    expect(store.load().entries).toEqual([]);
  });
});

describe("TC-HIS-002 invalid or old history entries are discarded on load", () => {
  it("loads only valid entries and says how many were discarded", () => {
    const storage = new MemoryStorage();
    const valid = { payload: payload(1), savedAt: "2026-11-06T10:00:00.000Z" };
    const old = { payload: { ...payload(2), schemaVersion: "0" }, savedAt: valid.savedAt };
    storage.setItem(
      HISTORY_KEY,
      JSON.stringify({ version: 1, entries: [valid, old, { payload: "not a payload" }] }),
    );
    const { entries, notice } = createHistoryStore({ storage }).load();
    expect(ids(entries)).toEqual(["p1"]);
    expect(notice).toBe("2 saved inspections were discarded: invalid or from an older version.");
  });

  it("clears history that is not readable at all", () => {
    const storage = new MemoryStorage();
    storage.setItem(HISTORY_KEY, "{not json");
    const { entries, notice } = createHistoryStore({ storage }).load();
    expect(entries).toEqual([]);
    expect(notice).toMatch(/could not be read/i);
    expect(storage.getItem(HISTORY_KEY)).toBeNull();
  });
});

describe("TC-HIS-003 restoring from history (component)", () => {
  beforeEach(() => localStorage.clear());

  it("saves each run and restores payload, threshold, template and ordering", async () => {
    const first = payload(1, {
      request: {
        ...makePayload().request,
        threshold: 0.6,
        systemPromptTemplate: "First template.\n{{chunks}}",
        chunkOrdering: "document",
      },
    });
    const second = payload(2);
    const query = vi
      .fn<ApiClient["query"]>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const user = userEvent.setup();
    render(<App api={fakeApi(query)} />);
    const box = await screen.findByRole("textbox", { name: /query/i });
    await user.type(box, "query 1{Enter}");
    await screen.findByText("query 1", { selector: ".run-summary q" });
    await user.clear(box);
    await user.type(box, "query 2{Enter}");
    await screen.findByText("query 2", { selector: ".run-summary q" });

    await user.click(screen.getByRole("button", { name: "History (2)" }));
    const drawer = screen.getByRole("region", { name: "History" });
    const items = within(drawer).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("query 2");
    expect(items[1]).toHaveTextContent("query 1");
    expect(items[1]).toHaveTextContent("sample");
    expect(items[1]).toHaveTextContent("2 accepted");

    await user.click(within(items[1]!).getByRole("button", { name: /restore/i }));
    expect(await screen.findByText("query 1", { selector: ".run-summary q" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /query/i })).toHaveValue("query 1");
    expect(screen.getByRole("spinbutton", { name: /threshold/i })).toHaveValue(0.6);
    expect(screen.getByRole("textbox", { name: "System prompt template" })).toHaveValue(
      "First template.\n{{chunks}}",
    );
    expect(screen.getByRole("combobox", { name: "Chunk order" })).toHaveValue("document");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("keeps history across reloads and clears it only after confirmation", async () => {
    const user = userEvent.setup();
    const view = render(<App api={fakeApi()} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
    await screen.findByRole("button", { name: "History (1)" });
    view.unmount();

    render(<App api={fakeApi()} />);
    await user.click(await screen.findByRole("button", { name: "History (1)" }));
    const drawer = screen.getByRole("region", { name: "History" });
    await user.click(within(drawer).getByRole("button", { name: "Clear history" }));
    await user.click(within(drawer).getByRole("button", { name: "Cancel" }));
    expect(within(drawer).getAllByRole("listitem")).toHaveLength(1);

    await user.click(within(drawer).getByRole("button", { name: "Clear history" }));
    expect(within(drawer).getByText("Delete all 1 saved inspections?")).toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "Delete" }));
    expect(within(drawer).queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "History (0)" })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(HISTORY_KEY)).toBeNull());
  });

  it("shows the discard notice from loading", async () => {
    localStorage.setItem(HISTORY_KEY, "{not json");
    render(<App api={fakeApi()} />);
    expect(await screen.findByText(/could not be read/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/could not be read/i)).not.toBeInTheDocument();
  });
});
