import { EmbeddingError } from "@rpi/shared";
import { METRIC_SET, METRIC_SET_QUERY_VECTOR, StaticEmbeddingProvider } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider, InMemoryAdapter } from "../../src";
import { describeAdapterContract } from "./contract";

const files = (map: Record<string, unknown>) => async (path: string) => {
  if (!(path in map)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  const value = map[path];
  return typeof value === "string" ? value : JSON.stringify(value);
};

const metricSetJson = METRIC_SET.map(({ id, text, source, embedding, metadata }) => ({
  id,
  text,
  source,
  embedding,
  metadata,
}));

async function connected(
  data: unknown = metricSetJson,
  embeddings = new StaticEmbeddingProvider(METRIC_SET_QUERY_VECTOR),
) {
  const adapter = new InMemoryAdapter({
    embeddings,
    readFile: files({ "/w/store.json": data }),
    cwd: "/w",
  });
  await adapter.connect({ id: "mem", kind: "in-memory", options: { path: "store.json" } });
  return adapter;
}

describeAdapterContract("InMemoryAdapter", () => connected());

describe("TC-ADP-006 InMemoryAdapter loads valid files and rejects malformed ones", () => {
  it("loads all chunks from a valid file", async () => {
    const adapter = await connected();
    expect(adapter.size).toBe(METRIC_SET.length);
    expect(adapter.capabilities()).toMatchObject({
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      embeddingDimensions: 3,
    });
  });

  it.each([
    [
      "missing embedding on item 2",
      metricSetJson.map((c, i) => (i === 2 ? { ...c, embedding: undefined } : c)),
      /item 2.*embedding/,
    ],
    [
      "mixed dimensions",
      metricSetJson.map((c, i) => (i === 3 ? { ...c, embedding: [1, 0] } : c)),
      /item 3 has 2 dimensions, expected 3/,
    ],
    [
      "a zero vector",
      metricSetJson.map((c, i) => (i === 1 ? { ...c, embedding: [0, 0, 0] } : c)),
      /item 1 has a zero embedding/,
    ],
    ["duplicate ids", [...metricSetJson, metricSetJson[0]], /duplicate id "m-1.0"/],
    ["a non-array", { chunks: [] }, /expected an array/i],
    ["invalid JSON", "{ nope", /store\.json is not valid JSON/],
  ])("rejects %s", async (_label, data, message) => {
    const error = await connected(data).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ADAPTER_CONNECT_FAILED", adapterKind: "in-memory" });
    expect((error as Error).message).toMatch(message);
  });

  it("reports a missing file with its resolved path", async () => {
    const adapter = new InMemoryAdapter({
      embeddings: new FakeEmbeddingProvider(),
      readFile: files({}),
      cwd: "/w",
    });
    await expect(
      adapter.connect({ id: "m", kind: "in-memory", options: { path: "nope.json" } }),
    ).rejects.toThrow(/\/w\/nope\.json/);
  });

  it("requires options.path", async () => {
    const adapter = new InMemoryAdapter({
      embeddings: new FakeEmbeddingProvider(),
      readFile: files({}),
      cwd: "/w",
    });
    await expect(adapter.connect({ id: "m", kind: "in-memory", options: {} })).rejects.toThrow(
      /options\.path/,
    );
  });
});

describe("TC-ADP-007 InMemoryAdapter raises a dimension mismatch naming both dimensions", () => {
  it("fails search with EMBEDDING_DIMENSION_MISMATCH", async () => {
    const adapter = await connected(metricSetJson, new StaticEmbeddingProvider([1, 0, 0, 0, 0]));
    const error = await adapter
      .search("q", { topK: 5, threshold: 0.5, includeRejected: true })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmbeddingError);
    expect(error).toMatchObject({ code: "EMBEDDING_DIMENSION_MISMATCH" });
    expect((error as Error).message).toMatch(/5 dimensions.*3/);
    expect((error as EmbeddingError).hint).toMatch(/embedding model the store was built with/);
  });
});

describe("TC-ADP-008 InMemoryAdapter cosine ranking matches known similarities", () => {
  it("returns the metric set scores with negatives clamped to 0", async () => {
    const adapter = await connected();
    const results = await adapter.search("q", { topK: 5, threshold: 0, includeRejected: true });
    expect(results.map((c) => c.id)).toEqual(["m-1.0", "m-0.8", "m-0.5", "m-0.0", "m--0.6"]);
    const expected = [1, 0.8, 0.5, 0, 0];
    results.forEach((c, i) => expect(c.score).toBeCloseTo(expected[i]!, 6));
    expect(results.at(-1)!.rawScore).toBeCloseTo(-0.6, 6);
  });

  it("over-fetches topK × candidateMultiplier candidates", async () => {
    const adapter = await connected();
    const results = await adapter.search("q", {
      topK: 1,
      threshold: 0.9,
      includeRejected: true,
      candidateMultiplier: 2,
    });
    expect(results.map((c) => [c.id, c.rejected])).toEqual([
      ["m-1.0", false],
      ["m-0.8", true],
    ]);
  });

  it("refuses to search before connect", async () => {
    const adapter = new InMemoryAdapter({
      embeddings: new FakeEmbeddingProvider(),
      readFile: files({}),
      cwd: "/",
    });
    await expect(
      adapter.search("q", { topK: 1, threshold: 0, includeRejected: true }),
    ).rejects.toMatchObject({ code: "RETRIEVAL_FAILED" });
  });
});
