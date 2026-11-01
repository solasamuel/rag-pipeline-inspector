import { createServer } from "node:net";
import { METRIC_SET, METRIC_SET_QUERY_VECTOR, StaticEmbeddingProvider } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { ChromaAdapter } from "../../src";
import type { ChromaClientLike } from "../../src";
import { describeAdapterContract } from "./contract";
import { FakeChromaClient, FakeChromaCollection } from "./fake-chroma";
import type { ChromaSpace, FakeRecord } from "./fake-chroma";

const metricRecords: FakeRecord[] = METRIC_SET.map(({ id, text, source, embedding }) => ({
  id,
  document: text,
  embedding,
  metadata: { source },
}));

function adapterFor(client: ChromaClientLike, vector = METRIC_SET_QUERY_VECTOR) {
  return new ChromaAdapter({
    embeddings: new StaticEmbeddingProvider(vector),
    createClient: () => client,
  });
}

async function connected(space: ChromaSpace | undefined, records = metricRecords) {
  const collection = new FakeChromaCollection({
    name: "docs",
    records,
    ...(space ? { space } : {}),
  });
  const adapter = adapterFor(new FakeChromaClient([collection]));
  await adapter.connect({
    id: "chroma",
    kind: "chroma",
    options: { url: "http://localhost:8000", collection: "docs" },
  });
  return { adapter, collection };
}

for (const space of ["l2", "cosine", "ip"] as const) {
  describeAdapterContract(`ChromaAdapter (${space})`, async () => (await connected(space)).adapter);
}

describe("TC-ADP-010 ChromaAdapter connects and lists available collections on 404", () => {
  const client = () =>
    new FakeChromaClient([
      new FakeChromaCollection({ name: "docs", records: metricRecords }),
      new FakeChromaCollection({ name: "faq", records: metricRecords }),
    ]);

  it("connects to an existing collection", async () => {
    const adapter = adapterFor(client());
    await adapter.connect({
      id: "c",
      kind: "chroma",
      options: { url: "http://localhost:8000", collection: "docs" },
    });
    expect(adapter.name).toBe("Chroma (docs)");
  });

  it("names the available collections when the collection is missing", async () => {
    const adapter = adapterFor(client());
    await expect(
      adapter.connect({
        id: "c",
        kind: "chroma",
        options: { url: "http://localhost:8000", collection: "doc" },
      }),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/"doc" not found.*Available: docs, faq/),
    });
  });

  it("names host and port when Chroma is unreachable (real client)", async () => {
    const port = await unusedPort();
    const adapter = new ChromaAdapter({ embeddings: new StaticEmbeddingProvider([1, 0, 0]) });
    await expect(
      adapter.connect({
        id: "c",
        kind: "chroma",
        options: { url: `http://127.0.0.1:${port}`, collection: "docs" },
      }),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringContaining(`127.0.0.1:${port}`),
      hint: expect.stringMatching(/chroma run/),
    });
  });

  it("rejects invalid options with the expected shape", async () => {
    const adapter = adapterFor(client());
    await expect(
      adapter.connect({ id: "c", kind: "chroma", options: { url: "not a url" } }),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/options\.(url|collection)/),
    });
  });
});

describe("TC-ADP-011 ChromaAdapter discovers metric from hnsw:space", () => {
  it.each([
    ["l2", "metadata", "l2"],
    ["cosine", "metadata", "cosine_distance"],
    ["ip", "metadata", "inner_product"],
    ["cosine", "configuration", "cosine_distance"],
  ] as const)("%s declared in %s → %s", async (space, declaredIn, metric) => {
    const collection = new FakeChromaCollection({
      name: "docs",
      records: metricRecords,
      space,
      declaredIn,
    });
    const adapter = adapterFor(new FakeChromaClient([collection]));
    await adapter.connect({
      id: "c",
      kind: "chroma",
      options: { url: "http://localhost:8000", collection: "docs" },
    });
    expect(adapter.capabilities()).toMatchObject({ nativeMetric: metric, supportsRejected: true });
  });

  it("defaults to l2 (squared) when no space is declared", async () => {
    const { adapter } = await connected(undefined);
    expect(adapter.capabilities().nativeMetric).toBe("l2");
    const [top] = await adapter.search("q", { topK: 1, threshold: 0, includeRejected: true });
    // Identical unit vectors: squared distance 0 → score 1; d²=2 (orthogonal) must map to 0.5.
    expect(top).toMatchObject({ id: "m-1.0", score: 1, rawScore: 0, rawMetric: "l2" });
  });
});

describe("TC-ADP-012 ChromaAdapter produces identical rankings across distance spaces", () => {
  it("orders the metric set the same way in l2, cosine and ip", async () => {
    const orders = await Promise.all(
      (["l2", "cosine", "ip"] as const).map(async (space) => {
        const { adapter } = await connected(space);
        const results = await adapter.search("q", { topK: 5, threshold: 0, includeRejected: true });
        return results.map((c) => c.id);
      }),
    );
    expect(orders[0]).toEqual(["m-1.0", "m-0.8", "m-0.5", "m-0.0", "m--0.6"]);
    expect(orders[1]).toEqual(orders[0]);
    expect(orders[2]).toEqual(orders[0]);
  });
});

describe("TC-ADP-013 ChromaAdapter cosine distance maps to expected scores", () => {
  it("keeps distances as rawScore and maps score = clamp(1 - d)", async () => {
    const { adapter } = await connected("cosine");
    const results = await adapter.search("q", { topK: 5, threshold: 0.7, includeRejected: true });
    const raw = results.map((c) => c.rawScore);
    [0, 0.2, 0.5, 1.0, 1.6].forEach((d, i) => expect(raw[i]).toBeCloseTo(d, 9));
    const scores = results.map((c) => c.score);
    [1, 0.8, 0.5, 0, 0].forEach((s, i) => expect(scores[i]).toBeCloseTo(s, 9));
    expect(results.every((c) => c.rawMetric === "cosine_distance")).toBe(true);
    expect(results.map((c) => c.rejected)).toEqual([false, false, true, true, true]);
  });

  it("converts ip distance back to the dot product", async () => {
    const { adapter } = await connected("ip");
    const results = await adapter.search("q", { topK: 5, threshold: 0, includeRejected: true });
    [1, 0.8, 0.5, 0, -0.6].forEach((dot, i) => expect(results[i]!.rawScore).toBeCloseTo(dot, 9));
    expect(results[0]!.score).toBeCloseTo(1, 9);
    expect(results[4]!.score).toBeCloseTo(0.2, 9);
  });
});

describe("TC-ADP-014 ChromaAdapter over-fetches and resolves source from metadata", () => {
  const keys = [
    { source: "a.md" },
    { filename: "b.txt" },
    { url: "https://example.com/c" },
    { doc_id: "doc-d" },
    null,
    { filename: "ignored.txt", source: "wins.md" },
  ];
  const records: FakeRecord[] = Array.from({ length: 30 }, (_, i) => ({
    id: `doc-${i}`,
    document: `Document ${i}`,
    embedding: [1, i / 10, 0],
    metadata: keys[i % keys.length]!,
  }));

  it("requests topK × 3 results including documents, metadatas and distances", async () => {
    const { adapter, collection } = await connected("cosine", records);
    const results = await adapter.search("q", { topK: 5, threshold: 0.9, includeRejected: true });
    expect(collection.queries[0]).toMatchObject({
      nResults: 15,
      include: ["documents", "metadatas", "distances"],
    });
    expect(results).toHaveLength(15);
    expect(results.filter((c) => !c.rejected)).toHaveLength(5);
  });

  it("resolves source by precedence and falls back to the id", async () => {
    const { adapter } = await connected("cosine", records);
    const results = await adapter.search("q", { topK: 30, threshold: 0, includeRejected: true });
    const byId = new Map(results.map((c) => [c.id, c]));
    expect(byId.get("doc-0")!.source).toBe("a.md");
    expect(byId.get("doc-1")!.source).toBe("b.txt");
    expect(byId.get("doc-2")!.source).toBe("https://example.com/c");
    expect(byId.get("doc-3")!.source).toBe("doc-d");
    expect(byId.get("doc-4")!.source).toBe("doc-4");
    expect(byId.get("doc-4")!.metadata).toEqual({});
    expect(byId.get("doc-5")!.source).toBe("wins.md");
    expect(byId.get("doc-0")!.text).toBe("Document 0");
  });
});

describe("TK-03.03.04 ChromaAdapter maps query errors with remediation hints", () => {
  it("reports an embedding dimension mismatch", async () => {
    const collection = new FakeChromaCollection({ name: "docs", records: metricRecords });
    const adapter = adapterFor(new FakeChromaClient([collection]), new Array(256).fill(0.1));
    await adapter.connect({
      id: "c",
      kind: "chroma",
      options: { url: "http://localhost:8000", collection: "docs" },
    });
    await expect(
      adapter.search("q", { topK: 5, threshold: 0.7, includeRejected: true }),
    ).rejects.toMatchObject({
      code: "EMBEDDING_DIMENSION_MISMATCH",
      message: expect.stringMatching(/dimension of 3, got 256/),
      hint: expect.stringMatching(/embeddingProvider/),
    });
  });

  it("warns once when ip scores show the vectors are not unit-normalised", async () => {
    const records = metricRecords.map((r) => ({ ...r, embedding: r.embedding.map((x) => x * 3) }));
    const { adapter } = await connected("ip", records);
    const warnings = new Set<string>();
    await adapter.search(
      "q",
      { topK: 5, threshold: 0.7, includeRejected: true },
      { warn: (w) => warnings.add(w) },
    );
    expect([...warnings]).toEqual([expect.stringMatching(/not unit-normalised/)]);
  });
});

/** TK-03.03.05: runs against a real Chroma when RPI_IT_CHROMA_URL is set (e.g. http://localhost:8000). */
describe.runIf(process.env.RPI_IT_CHROMA_URL)("TC-ADP-012 (integration) real Chroma", () => {
  it("ranks identically across l2, cosine and ip collections", async () => {
    const { ChromaClient } = await import("chromadb");
    const url = new URL(process.env.RPI_IT_CHROMA_URL!);
    const client = new ChromaClient({ host: url.hostname, port: Number(url.port || 8000) });
    const orders: string[][] = [];
    for (const space of ["l2", "cosine", "ip"] as const) {
      const name = `rpi-it-${space}-${Date.now()}`;
      const collection = await client.createCollection({
        name,
        configuration: { hnsw: { space } },
        embeddingFunction: null,
      });
      try {
        await collection.add({
          ids: METRIC_SET.map((m) => m.id),
          embeddings: METRIC_SET.map((m) => m.embedding),
          documents: METRIC_SET.map((m) => m.text),
          metadatas: METRIC_SET.map((m) => ({ source: m.source })),
        });
        const adapter = new ChromaAdapter({
          embeddings: new StaticEmbeddingProvider(METRIC_SET_QUERY_VECTOR),
        });
        await adapter.connect({
          id: "it",
          kind: "chroma",
          options: { url: url.origin, collection: name },
        });
        const results = await adapter.search("q", { topK: 5, threshold: 0, includeRejected: true });
        orders.push(results.map((c) => c.id));
        expect(adapter.capabilities().nativeMetric).toBe(
          { l2: "l2", cosine: "cosine_distance", ip: "inner_product" }[space],
        );
        expect(results[0]!.score).toBeGreaterThan(results[4]!.score);
      } finally {
        await client.deleteCollection({ name });
      }
    }
    expect(orders[1]).toEqual(orders[0]);
    expect(orders[2]).toEqual(orders[0]);
  });
});

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}
