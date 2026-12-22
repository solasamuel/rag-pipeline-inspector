// Regenerates fixtures/remote-pipeline/notes/: the seeded corpus (TD-REMOTE-CORPUS) written out as
// the markdown notes it was chunked from, so a file-directory adapter can index the same notes and
// the compare view can be tested across chunkers (TC-HYB-020).
// Usage: pnpm fixtures:notes
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SEEDED_CORPUS } from "../packages/testing/src";

export const NOTES_DIR = join("fixtures", "remote-pipeline", "notes");

/** Relative path → file text: each chunk under its last heading, in corpus order. */
export function buildRemoteNotes(): Map<string, string> {
  const files = new Map<string, string[]>();
  for (const chunk of SEEDED_CORPUS.chunks) {
    const heading = chunk.headingPath.at(-1);
    const level = Math.max(1, chunk.headingPath.length);
    const block = heading ? `${"#".repeat(level)} ${heading}\n\n${chunk.text}` : chunk.text;
    files.set(chunk.path, [...(files.get(chunk.path) ?? []), block]);
  }
  return new Map([...files].map(([path, blocks]) => [path, `${blocks.join("\n\n")}\n`]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  rmSync(NOTES_DIR, { recursive: true, force: true });
  const notes = buildRemoteNotes();
  for (const [path, text] of notes) {
    const file = join(NOTES_DIR, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  console.log(`wrote ${notes.size} notes to ${NOTES_DIR}/`);
}
