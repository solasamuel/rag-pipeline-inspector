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

    const results = await adapter.search("What value of the Hubble constant should I use?", {
      topK: 5,
      threshold: 0.7,
      includeRejected: true,
    });
    expect(results.some((c) => !c.rejected)).toBe(true);
    expect(results.some((c) => c.rejected)).toBe(true);
    const sources = results.filter((c) => !c.rejected).map((c) => c.source);
    expect(sources).toContain("reference/cosmology.md");
    expect(sources).toContain("archive/cosmology-2001.md");
  });
});

describe("fixtures/README.md scenarios hold on the sample store", () => {
  const search = async (query: string) => {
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
    return adapter.search(query, { topK: 50, threshold: 0.7, includeRejected: true });
  };

  it("conflicting context: the current and superseded Hubble constants tie and are both accepted", async () => {
    const [a, b, next] = await search("What value of the Hubble constant should I use?");
    expect([a!.id, b!.id].sort()).toEqual([
      "archive/cosmology-2001.md#0",
      "reference/cosmology.md#0",
    ]);
    expect(a!.score).toBeCloseTo(b!.score, 6);
    expect(a!.rejected).toBe(false);
    expect(next!.rejected).toBe(true);
  });

  it("threshold cut-off: the flat-field answer scores just under 0.7 and nothing passes", async () => {
    const [top, next] = await search("What exposure time should I use for flat fields?");
    expect(top).toMatchObject({ id: "instruments/camera.md#0", rejected: true });
    expect(top!.score).toBeGreaterThan(0.6);
    expect(top!.score).toBeLessThan(0.7);
    expect(next!.score).toBeLessThan(0.6);
  });

  it("healthy retrieval: one spectrograph chunk is accepted, the rest stay near 0.5", async () => {
    const [top, next] = await search("How do I calibrate the spectrograph?");
    expect(top).toMatchObject({ id: "instruments/spectrograph.md#0", rejected: false });
    expect(next!.score).toBeLessThan(0.6);
  });

  it("ungrounded answer: the redshift chunk is retrieved with a high score", async () => {
    const [top, next] = await search("What causes the redshift of distant galaxies?");
    expect(top).toMatchObject({ id: "reference/galaxies.md#0", rejected: false });
    expect(top!.score).toBeGreaterThan(0.8);
    expect(next!.rejected).toBe(true);
  });
});

describe("fixtures/sample.json is in sync with fixtures/sample-source.json", () => {
  it("matches a fresh build", async () => {
    const { buildSample } = await import("../../../../scripts/build-sample");
    const committed = JSON.parse(await readFile(`${repoRoot}fixtures/sample.json`, "utf8"));
    expect(committed).toEqual(await buildSample(`${repoRoot}fixtures/sample-source.json`));
  });
});
