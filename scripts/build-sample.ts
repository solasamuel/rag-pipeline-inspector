// Regenerates fixtures/sample.json from fixtures/sample-source.json using the offline fake embeddings.
// Usage: pnpm fixtures:sample
import { readFileSync, writeFileSync } from "node:fs";
import { FakeEmbeddingProvider } from "../packages/core/src/embeddings/fake";

export const SAMPLE_PROVIDER = new FakeEmbeddingProvider(256);

interface SourceDoc {
  source: string;
  chunks: string[];
}

export async function buildSample(sourcePath: string) {
  const docs = JSON.parse(readFileSync(sourcePath, "utf8")) as SourceDoc[];
  const items = docs.flatMap((doc) =>
    doc.chunks.map((text, ordinal) => ({
      id: `${doc.source}#${ordinal}`,
      text,
      source: doc.source,
      metadata: { path: doc.source, ordinal },
    })),
  );
  const embeddings = await SAMPLE_PROVIDER.embed(
    items.map((i) => i.text),
    "document",
  );
  return items.map((item, i) => ({
    ...item,
    embedding: embeddings[i]!.map((x) => Math.round(x * 1e6) / 1e6),
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sample = await buildSample("fixtures/sample-source.json");
  writeFileSync("fixtures/sample.json", JSON.stringify(sample) + "\n");
  console.log(`wrote ${sample.length} chunks to fixtures/sample.json`);
}
