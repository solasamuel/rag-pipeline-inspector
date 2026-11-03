import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  EmbeddingCache,
  FakeEmbeddingProvider,
  cacheKey,
  createEmbeddingProvider,
} from "../../src";
import type { EmbeddingProvider } from "../../src";
import { embeddingsResponse, fakeFetch } from "./helpers";

const tempDir = () => mkdtemp(join(tmpdir(), "rpi-cache-"));

/** Wraps a provider and records every embed() call. */
function counting(inner: EmbeddingProvider) {
  const calls: string[][] = [];
  const provider: EmbeddingProvider = {
    id: inner.id,
    dimensions: inner.dimensions,
    embed: vi.fn(async (texts: string[], kind) => {
      calls.push([...texts]);
      return inner.embed(texts, kind);
    }),
  };
  return { provider, calls };
}

describe("TC-EMB-007 cache hit/miss and batched misses", () => {
  it("embeds only unique misses, in one call, with outputs aligned to inputs", async () => {
    const cache = new EmbeddingCache({ path: join(await tempDir(), "cache.json") });
    const fake = new FakeEmbeddingProvider(256);
    const { provider, calls } = counting(fake);

    const first = await cache.getOrEmbedMany(provider, ["a", "b", "a"]);
    expect(calls).toEqual([["a", "b"]]);
    expect(first).toHaveLength(3);
    expect(first[0]).toEqual(first[2]);
    expect(first[1]).toEqual((await fake.embed(["b"], "document"))[0]);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 2, entries: 2 });

    const second = await cache.getOrEmbedMany(provider, ["a", "b", "c"]);
    expect(calls).toEqual([["a", "b"], ["c"]]);
    expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
    expect(cache.stats()).toMatchObject({ hits: 3, misses: 3, entries: 3 });
  });

  it("makes no provider call when everything is cached", async () => {
    const cache = new EmbeddingCache({ path: join(await tempDir(), "cache.json") });
    const { provider, calls } = counting(new FakeEmbeddingProvider(64));
    await cache.getOrEmbedMany(provider, ["x"]);
    await cache.getOrEmbedMany(provider, ["x", "x"]);
    await cache.getOrEmbedMany(provider, []);
    expect(calls).toEqual([["x"]]);
  });

  it("keys by sha256(providerId + NUL + text)", () => {
    expect(cacheKey("fake:256", "hello")).toBe(
      createHash("sha256").update("fake:256\u0000hello").digest("hex"),
    );
  });

  it("persists across instances after flush, and reports the file size", async () => {
    const path = join(await tempDir(), "nested", "cache.json");
    const writer = new EmbeddingCache({ path });
    await writer.getOrEmbedMany(new FakeEmbeddingProvider(32), ["p", "q"], ["a.md", "b.md"]);
    await writer.flush();

    const { provider, calls } = counting(new FakeEmbeddingProvider(32));
    const reader = new EmbeddingCache({ path });
    await reader.getOrEmbedMany(provider, ["q", "p"]);
    expect(calls).toEqual([]);
    expect(reader.stats()).toMatchObject({ hits: 2, misses: 0, entries: 2 });
    expect(reader.stats().bytes).toBe((await readFile(path)).byteLength);

    const stored = JSON.parse(await readFile(path, "utf8"));
    expect(Object.values(stored.entries)).toContainEqual(
      expect.objectContaining({ text: "p", source: "a.md", providerId: "fake:32", dimensions: 32 }),
    );
  });
});

describe("TC-EMB-008 switching provider never returns stale vectors", () => {
  it("treats the same text under another provider id as a miss", async () => {
    const cache = new EmbeddingCache({ path: join(await tempDir(), "cache.json") });
    await cache.getOrEmbedMany(new FakeEmbeddingProvider(256), ["a", "b"]);
    const { provider, calls } = counting(new FakeEmbeddingProvider(512));
    const vectors = await cache.getOrEmbedMany(provider, ["a", "b"]);
    expect(calls).toEqual([["a", "b"]]);
    expect(vectors.every((v) => v.length === 512)).toBe(true);
  });
});

describe("TC-EMB-009 cache flush is atomic and a corrupt cache is quarantined", () => {
  it("leaves the existing file intact when a flush dies after writing the temp file", async () => {
    const path = join(await tempDir(), "cache.json");
    const good = new EmbeddingCache({ path });
    await good.getOrEmbedMany(new FakeEmbeddingProvider(16), ["kept"]);
    await good.flush();
    const before = await readFile(path, "utf8");

    const crashing = new EmbeddingCache({
      path,
      fs: {
        readFile: (p) => readFile(p, "utf8"),
        writeFile: (p, data) => writeFile(p, data),
        rename: async () => {
          throw new Error("killed mid-flush");
        },
      },
    });
    await crashing.getOrEmbedMany(new FakeEmbeddingProvider(16), ["lost"]);
    await expect(crashing.flush()).rejects.toThrow("killed mid-flush");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("renames a corrupt file to *.corrupt-<ts>, warns and starts empty", async () => {
    const dir = await tempDir();
    const path = join(dir, "cache.json");
    await writeFile(path, '{"version":1,"entries":{"abc":{"embed');
    const warn = vi.fn();
    const cache = new EmbeddingCache({ path, warn, now: () => new Date("2026-11-03T10:00:00Z") });
    const { provider, calls } = counting(new FakeEmbeddingProvider(16));
    await cache.getOrEmbedMany(provider, ["fresh"]);
    expect(calls).toEqual([["fresh"]]);
    expect(cache.stats().entries).toBe(1);
    expect(await readdir(dir)).toContain(
      `cache.json.corrupt-${Date.parse("2026-11-03T10:00:00Z")}`,
    );
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/corrupt.*cache\.json\.corrupt-/));
  });

  it("quarantines entries that fail validation", async () => {
    const dir = await tempDir();
    const path = join(dir, "cache.json");
    await writeFile(path, JSON.stringify({ version: 1, entries: { k: { embedding: "nope" } } }));
    const warn = vi.fn();
    const cache = new EmbeddingCache({ path, warn });
    await cache.getOrEmbedMany(new FakeEmbeddingProvider(8), ["x"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect((await readdir(dir)).some((f) => f.startsWith("cache.json.corrupt-"))).toBe(true);
  });

  it("does not write when nothing changed", async () => {
    const path = join(await tempDir(), "cache.json");
    const writes = vi.fn();
    const cache = new EmbeddingCache({
      path,
      fs: { readFile: async () => undefined, writeFile: writes, rename },
    });
    await cache.flush();
    expect(writes).not.toHaveBeenCalled();
  });
});

describe("TC-EMB-010 cache file contains no secrets", () => {
  it("never writes the provider's API key", async () => {
    const CANARY = "pa-CANARY-7f3e19";
    const { fetch, requests } = fakeFetch(embeddingsResponse(8));
    const provider = createEmbeddingProvider("voyage:voyage-3.5", { voyageApiKey: CANARY, fetch });
    const path = join(await tempDir(), "cache.json");
    const cache = new EmbeddingCache({ path });
    await cache.getOrEmbedMany(
      provider,
      ["Refunds within 30 days.", "Express shipping."],
      ["a.md", "b.md"],
    );
    await cache.flush();
    expect(requests[0]!.headers.authorization).toContain(CANARY);
    expect(await readFile(path, "utf8")).not.toContain(CANARY);
  });
});
