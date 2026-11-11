// Node-side performance cases for ARCHITECTURE §12.5. Browser budgets (TC-PRF-002/003) are in
// e2e/performance.spec.ts. Run with `pnpm perf`; `pnpm perf --check` gates CI.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BruteForceIndex,
  EmbeddingCache,
  FakeEmbeddingProvider,
  FileDirectoryAdapter,
} from "../packages/core/src";
import type { EmbeddingProvider } from "../packages/core/src";
import { createApp } from "../apps/server/src/app";
import { loadConfig } from "../apps/server/src/config";
import { createRuntime } from "../apps/server/src/runtime";

export interface PerfCase {
  id: string;
  title: string;
  /** p95 budget in milliseconds. */
  budgetMs: number;
  iterations: number;
  warmup: number;
  /** Builds fixtures once and returns the operation to time. */
  setup: () => Promise<() => unknown>;
}

/** Deterministic pseudo-random numbers in [-1, 1). */
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1;
}

const REPO = new URL("..", import.meta.url).pathname;

export const PERF_CASES: PerfCase[] = [
  {
    id: "TC-PRF-001",
    title: "In-memory search, 10k chunks × 1024 dims (query vector precomputed)",
    budgetMs: 50,
    iterations: 30,
    warmup: 3,
    setup: async () => {
      const rand = seeded(7);
      const index = new BruteForceIndex(
        Array.from({ length: 10_000 }, (_, i) => ({
          id: `c${i}`,
          text: "",
          source: `doc-${i % 100}.md`,
          metadata: {},
          embedding: Array.from({ length: 1024 }, rand),
        })),
      );
      const query = Array.from({ length: 1024 }, rand);
      // topK 50 with the default 3× over-fetch.
      return () => index.search(query, 150);
    },
  },
  {
    id: "TC-PRF-004",
    title: "File directory cold index, 200 files, fully warm embedding cache",
    budgetMs: 2000,
    iterations: 10,
    warmup: 1,
    setup: async () => {
      const root = await mkdtemp(join(tmpdir(), "rpi-perf-docs-"));
      for (let i = 0; i < 200; i++) {
        await mkdir(join(root, `section-${i % 10}`), { recursive: true });
        const paragraphs = Array.from(
          { length: 4 },
          (_, p) =>
            `Document ${i}, paragraph ${p}. Orders ship within two working days; returns are accepted for thirty days with a receipt, and refunds reach the original payment method within five days.`,
        );
        await writeFile(join(root, `section-${i % 10}`, `doc-${i}.md`), paragraphs.join("\n\n"));
      }
      const cachePath = join(await mkdtemp(join(tmpdir(), "rpi-perf-cache-")), "cache.json");
      const fake = new FakeEmbeddingProvider(256);
      const config = { id: "docs", kind: "file-directory" as const, options: { root } };
      // Warm the cache once; every timed run must then embed nothing.
      await new FileDirectoryAdapter({
        embeddings: fake,
        cache: new EmbeddingCache({ path: cachePath }),
        cwd: "/",
      }).connect(config);
      const guarded: EmbeddingProvider = {
        id: fake.id,
        dimensions: fake.dimensions,
        embed: async (texts, kind) => {
          if (kind === "document") throw new Error(`cache miss for ${texts.length} chunks`);
          return fake.embed(texts, kind);
        },
      };
      return () =>
        new FileDirectoryAdapter({
          embeddings: guarded,
          cache: new EmbeddingCache({ path: cachePath }),
          cwd: "/",
        }).connect(config);
    },
  },
  {
    id: "TC-PRF-005",
    title: "/query server overhead with zero-latency embeddings and Claude",
    budgetMs: 100,
    iterations: 50,
    warmup: 5,
    setup: async () => {
      const { config } = loadConfig({
        argv: [],
        env: { RPI_TEST_MODE: "1" },
        cwd: REPO,
        readFile: () => undefined,
      });
      const app = createApp({ config, ...createRuntime(config, () => {}) });
      const body = JSON.stringify({
        query: "How many days do I have to return an item for a refund?",
        adapterId: "sample",
      });
      return async () => {
        const res = await app.request("/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        if (res.status !== 200) throw new Error(`/query returned ${res.status}`);
        await res.json();
      };
    },
  },
];
