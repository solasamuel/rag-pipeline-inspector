import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { makePipelinePayload } from "@rpi/testing";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ExportDialog } from "../src/components/ExportDialog";
import { HISTORY_KEY, createHistoryStore } from "../src/state/history";
import { parseInspectionFile } from "../src/state/transfer";
import { makePayload } from "./fixtures";

const jsonFile = (content: unknown) =>
  new File([JSON.stringify(content)], "inspection.json", { type: "application/json" });

const release010 = (): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, "../../../fixtures/payloads/release-0.1.0-sample.json"),
      "utf8",
    ),
  );

beforeEach(() => localStorage.clear());

describe("TC-RMT-007 a pipeline run exports as version 2 and re-imports unchanged", () => {
  it("the imported payload equals the exported one, provenance and pipeline info included", async () => {
    const payload = makePipelinePayload();
    const exported = JSON.parse(JSON.stringify(payload, null, 2));
    expect(exported.schemaVersion).toBe("2");
    const result = await parseInspectionFile(jsonFile(exported));
    expect(result).toEqual({ ok: true, payload });
  });
});

describe("TC-RMT-008 version 1 files and history entries still load", () => {
  it("imports a file exported by release 0.1.0 as it was", async () => {
    const file = release010();
    const result = await parseInspectionFile(jsonFile(file));
    expect(result).toEqual({ ok: true, payload: file });
    expect(result.ok && result.payload.schemaVersion).toBe("1");
  });

  it("restores version 1 and version 2 history entries, and never rewrites a version 1 entry", () => {
    const v1 = { payload: makePayload({ id: "old" }), savedAt: "2026-11-06T10:00:00.000Z" };
    const v2 = { payload: makePipelinePayload({ id: "new" }), savedAt: "2027-01-04T10:00:00.000Z" };
    localStorage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, entries: [v2, v1] }));
    const store = createHistoryStore({ storage: localStorage });

    const loaded = store.load();
    expect(loaded.notice).toBeUndefined();
    expect(loaded.entries.map((e) => [e.payload.id, e.payload.schemaVersion])).toEqual([
      ["new", "2"],
      ["old", "1"],
    ]);

    store.add(makePipelinePayload({ id: "newer" }));
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY)!) as {
      entries: { payload: unknown }[];
    };
    expect(stored.entries).toHaveLength(3);
    expect(stored.entries[2]!.payload).toEqual(v1.payload);
  });
});

describe("TC-RMT-009 import rejects unknown versions and inconsistent version 2 files", () => {
  it("names the versions the inspector reads", async () => {
    await expect(
      parseInspectionFile(jsonFile({ ...makePipelinePayload(), schemaVersion: "3" })),
    ).resolves.toEqual({
      ok: false,
      reason: 'Unsupported export version "3"; this inspector reads versions "1" and "2".',
    });
  });

  it("rejects a version 2 pipeline file with provenance removed, naming the field", async () => {
    const payload = makePipelinePayload();
    delete payload.retrievedChunks[1]!.provenance;
    const result = await parseInspectionFile(jsonFile(payload));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(
      /^Not an inspection export: retrievedChunks\.1\.provenance/,
    );
  });

  it("rejects a research export by its kind", async () => {
    const result = await parseInspectionFile(
      jsonFile({ kind: "research-batch", schemaVersion: "2", trials: [] }),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'This is a "research-batch" file, not an inspection export.',
    });
  });

  it("the export dialog says what a remote run's file contains", () => {
    const noop = () => {};
    const { unmount } = render(
      <ExportDialog query="flat fields" remoteIndex onDownload={noop} onCancel={noop} />,
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "This file contains note text, paths, tags and content hashes from the remote index.",
    );
    unmount();
    render(<ExportDialog query="refunds" onDownload={noop} onCancel={noop} />);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/remote index/);
  });
});
