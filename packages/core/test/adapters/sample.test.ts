import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider, InMemoryAdapter } from "../../src";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));

describe("TC-ADP-009 sample fixture demonstrates accepted and rejected chunks", () => {
  it("returns accepted, rejected and conflicting near-duplicate chunks for the documented query", async () => {
    const adapter = new InMemoryAdapter({
      embeddings: new FakeEmbeddingProvider(256),
      readFile: (p) => readFile(p, "utf8"),
      cwd: repoRoot,
    });
    await adapter.connect({
      id: "sample",
      kind: "in-memory",
      options: { path: "fixtures/sample.json" },
    });
    expect(adapter.size).toBeGreaterThanOrEqual(40);

    const results = await adapter.search(
      "How many days do I have to return an item for a refund?",
      {
        topK: 5,
        threshold: 0.7,
        includeRejected: true,
      },
    );
    expect(results.some((c) => !c.rejected)).toBe(true);
    expect(results.some((c) => c.rejected)).toBe(true);
    const sources = results.filter((c) => !c.rejected).map((c) => c.source);
    expect(sources).toContain("policies/refunds.md");
    expect(sources).toContain("archive/refunds-2023.md");
  });
});

describe("fixtures/sample.json is in sync with fixtures/sample-source.json", () => {
  it("matches a fresh build", async () => {
    const { buildSample } = await import("../../../../scripts/build-sample");
    const committed = JSON.parse(await readFile(`${repoRoot}fixtures/sample.json`, "utf8"));
    expect(committed).toEqual(await buildSample(`${repoRoot}fixtures/sample-source.json`));
  });
});
