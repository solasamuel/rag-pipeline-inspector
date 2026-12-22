import type { SeededChunk, SeededCorpus } from "./reference-pipeline";
import { SEEDED_CORPUS } from "./reference-pipeline";

export const SYNTHETIC_QUERY = "Synthetic query for performance cases";

/**
 * A remote corpus whose one query fuses to exactly `candidates` candidates: a keyword list and a
 * vector list of 60 % each, overlapping by a fifth, with `textChars` of text per chunk (about
 * 5 000 for a 1 MiB response at 200 candidates). Deterministic. For TC-HYB-029 and TC-HYB-030.
 */
export function syntheticRemoteCorpus(candidates: number, textChars = 400): SeededCorpus {
  const sentence = "Observers record seeing, transparency and dome state before every exposure. ";
  const chunks: SeededChunk[] = Array.from({ length: candidates }, (_, i) => ({
    id: `c-syn-${String(i).padStart(3, "0")}`,
    path: `synthetic/section-${i % 12}.md`,
    headingPath: ["Synthetic", `Section ${i}`],
    tags: ["synthetic"],
    tokens: 40 + ((i * 37) % 160),
    text: `Chunk ${i}. ${sentence.repeat(Math.ceil(textChars / sentence.length))}`.slice(
      0,
      textChars,
    ),
    hash: i.toString(16).padStart(16, "0"),
    links: [],
  }));
  const listLength = Math.ceil(candidates * 0.6);
  const keyword = chunks
    .slice(0, listLength)
    .map((c, i): [string, number] => [c.id, -(12 - (i * 10) / listLength)]);
  const vector = chunks
    .slice(candidates - listLength)
    .reverse()
    .map((c, i): [string, number] => [c.id, 0.9 - (i * 0.5) / listLength]);
  return {
    ...SEEDED_CORPUS,
    indexVersion: `synthetic-${candidates}`,
    pipeline: { ...SEEDED_CORPUS.pipeline, keywordLimit: listLength, vectorLimit: listLength },
    chunks,
    queries: [{ query: SYNTHETIC_QUERY, scenario: "synthetic", keyword, vector }],
  };
}
