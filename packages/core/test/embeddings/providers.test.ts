import { describe, expect, it, vi } from "vitest";
import { EmbeddingError } from "@rpi/shared";
import {
  FakeEmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
  VoyageEmbeddingProvider,
  createEmbeddingProvider,
} from "../../src";
import { embeddingsResponse, fakeFetch, status } from "./helpers";

const noSleep = (_ms: number) => Promise.resolve();

describe("TC-EMB-001 provider factory parses provider ids", () => {
  const keys = { voyageApiKey: "vk", openaiApiKey: "ok" };

  it("creates the right provider and dimensions", () => {
    const voyage = createEmbeddingProvider("voyage:voyage-3.5", keys);
    expect(voyage).toBeInstanceOf(VoyageEmbeddingProvider);
    expect(voyage.dimensions).toBe(1024);

    const openai = createEmbeddingProvider("openai:text-embedding-3-small", keys);
    expect(openai).toBeInstanceOf(OpenAICompatibleEmbeddingProvider);
    expect(openai.dimensions).toBe(1536);

    const fake = createEmbeddingProvider("fake:64", {});
    expect(fake).toBeInstanceOf(FakeEmbeddingProvider);
    expect(fake.dimensions).toBe(64);
  });

  it("throws for unknown providers, listing supported ones", () => {
    expect(() => createEmbeddingProvider("bogus:x", {})).toThrow(/voyage.*openai.*fake/);
  });

  it("requires dimensions for models it does not know", () => {
    expect(() => createEmbeddingProvider("openai:nomic-embed-text", keys)).toThrow(/dimensions/);
    expect(
      createEmbeddingProvider("openai:nomic-embed-text", { ...keys, dimensions: 768 }).dimensions,
    ).toBe(768);
  });

  it("fails at embed time with a setup hint when the API key is missing", async () => {
    const provider = createEmbeddingProvider("voyage:voyage-3.5", {});
    const error = await provider.embed(["x"], "query").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmbeddingError);
    expect((error as EmbeddingError).hint).toMatch(/VOYAGE_API_KEY/);
  });
});

describe("TC-EMB-002 Voyage provider sends input_type for query vs document", () => {
  it("passes input_type and the API key", async () => {
    const { fetch, requests } = fakeFetch(embeddingsResponse(1024));
    const provider = new VoyageEmbeddingProvider({ model: "voyage-3.5", apiKey: "vk-123", fetch });
    await provider.embed(["q"], "query");
    await provider.embed(["d"], "document");
    expect(requests.map((r) => r.body.input_type)).toEqual(["query", "document"]);
    expect(requests[0]!.url).toBe("https://api.voyageai.com/v1/embeddings");
    expect(requests[0]!.headers.authorization).toBe("Bearer vk-123");
    expect(requests[0]!.body.model).toBe("voyage-3.5");
  });
});

describe("TC-EMB-003 OpenAI-compatible provider honours custom baseURL", () => {
  it("posts to <baseURL>/embeddings and orders vectors by index", async () => {
    const { fetch, requests } = fakeFetch(embeddingsResponse(3));
    const provider = new OpenAICompatibleEmbeddingProvider({
      model: "nomic-embed-text",
      dimensions: 3,
      baseURL: "http://localhost:11434/v1/",
      fetch,
    });
    const vectors = await provider.embed(["a", "b", "c"], "document");
    expect(requests[0]!.url).toBe("http://localhost:11434/v1/embeddings");
    expect(vectors).toEqual([
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
    ]);
  });
});

describe("TC-EMB-004 requests are batched", () => {
  it("splits 150 texts into 64 + 64 + 22 and preserves order", async () => {
    const { fetch, requests } = fakeFetch((req) =>
      Response.json({
        data: req.body.input.map((text, index) => ({ index, embedding: [Number(text)] })),
      }),
    );
    const provider = new VoyageEmbeddingProvider({
      model: "voyage-3.5",
      apiKey: "k",
      fetch,
      dimensions: 1,
    });
    const texts = Array.from({ length: 150 }, (_, i) => String(i));
    const vectors = await provider.embed(texts, "document");
    expect(requests.map((r) => r.body.input.length)).toEqual([64, 64, 22]);
    expect(vectors.map((v) => v[0])).toEqual(texts.map(Number));
  });

  it("returns [] without calling the API for empty input", async () => {
    const { fetch, requests } = fakeFetch(embeddingsResponse(1));
    await expect(
      new VoyageEmbeddingProvider({ model: "voyage-3.5", apiKey: "k", fetch }).embed([], "query"),
    ).resolves.toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe("TC-EMB-005 retry with backoff on 429/5xx, honouring Retry-After", () => {
  it("waits Retry-After seconds then succeeds", async () => {
    const sleep = vi.fn(noSleep);
    const { fetch, requests } = fakeFetch((req, call) =>
      call === 1 ? status(429, { "retry-after": "2" }) : embeddingsResponse(1)(req),
    );
    const provider = new VoyageEmbeddingProvider({
      model: "voyage-3.5",
      apiKey: "k",
      fetch,
      sleep,
      dimensions: 1,
    });
    await expect(provider.embed(["x"], "query")).resolves.toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("gives up with EMBEDDING_FAILED after max retries on 5xx", async () => {
    const sleep = vi.fn(noSleep);
    const { fetch, requests } = fakeFetch(() => status(500));
    const provider = new VoyageEmbeddingProvider({
      model: "voyage-3.5",
      apiKey: "k",
      fetch,
      sleep,
      maxRetries: 3,
    });
    const error = await provider.embed(["x"], "query").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmbeddingError);
    expect((error as EmbeddingError).code).toBe("EMBEDDING_FAILED");
    expect((error as EmbeddingError).message).toMatch(/voyage.*500/i);
    expect(requests).toHaveLength(4);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([500, 1000, 2000]);
  });

  it("does not retry 400", async () => {
    const { fetch, requests } = fakeFetch(() => status(400));
    const provider = new VoyageEmbeddingProvider({
      model: "voyage-3.5",
      apiKey: "k",
      fetch,
      sleep: noSleep,
    });
    await expect(provider.embed(["x"], "query")).rejects.toMatchObject({
      code: "EMBEDDING_FAILED",
    });
    expect(requests).toHaveLength(1);
  });

  it("rejects responses with the wrong number of vectors", async () => {
    const { fetch } = fakeFetch(() => Response.json({ data: [] }));
    const provider = new VoyageEmbeddingProvider({ model: "voyage-3.5", apiKey: "k", fetch });
    await expect(provider.embed(["x"], "query")).rejects.toThrow(/expected 1 embeddings, got 0/);
  });
});

describe("TC-EMB-006 embedding requests time out", () => {
  it("raises UPSTREAM_TIMEOUT naming the provider", async () => {
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
      )) as typeof fetch;
    const provider = new OpenAICompatibleEmbeddingProvider({
      model: "text-embedding-3-small",
      apiKey: "k",
      fetch: hang,
      timeoutMs: 20,
      maxRetries: 0,
    });
    const error = await provider.embed(["x"], "query").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    expect(String((error as Error).message)).toMatch(/openai.*timed out after 20 ms/i);
  });
});
