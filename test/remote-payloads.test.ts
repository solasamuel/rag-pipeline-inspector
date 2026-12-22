import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { InspectionPayloadSchema } from "../packages/shared/src";
import { describe, expect, it } from "vitest";
import { buildRemoteNotes, NOTES_DIR } from "../scripts/build-remote-notes";
import { buildRemotePayloads, payloadPath, serialise } from "../scripts/build-remote-payloads";

const REPO = resolve(import.meta.dirname, "..");

describe("fixtures/payloads/remote-*.json are what the server sends today", () => {
  it("match a fresh run of the real adapter and pipeline over the seeded corpus, and validate", async () => {
    const payloads = await buildRemotePayloads();
    for (const [name, payload] of Object.entries(payloads)) {
      expect(
        readFileSync(join(REPO, payloadPath(name)), "utf8"),
        `${name}: run pnpm fixtures:payloads`,
      ).toBe(serialise(payload));
      expect(InspectionPayloadSchema.safeParse(payload).success, name).toBe(true);
    }
  });
});

describe("fixtures/remote-pipeline/notes are the seeded corpus as files", () => {
  it("match a fresh build from corpus.json", () => {
    const notes = buildRemoteNotes();
    const onDisk = readdirSync(join(REPO, NOTES_DIR), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(join(REPO, NOTES_DIR), join(entry.parentPath, entry.name)))
      .sort();
    expect(onDisk, "run pnpm fixtures:notes").toEqual([...notes.keys()].sort());
    for (const [path, text] of notes) {
      expect(readFileSync(join(REPO, NOTES_DIR, path), "utf8"), path).toBe(text);
    }
  });
});
