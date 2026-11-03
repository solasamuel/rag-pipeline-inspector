import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { EmbeddingProvider } from "./provider";

/** The file operations the cache needs; injectable to simulate crashes in tests. */
export interface CacheFs {
  /** Returns undefined (or throws ENOENT) when the file does not exist. */
  readFile(path: string): Promise<string | undefined>;
  writeFile(path: string, data: string): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  mkdir?(path: string): Promise<unknown>;
}

const nodeFs: CacheFs = {
  readFile: (path) => readFile(path, "utf8"),
  writeFile: (path, data) => writeFile(path, data),
  rename,
  mkdir: (path) => mkdir(path, { recursive: true }),
};

export interface EmbeddingCacheOptions {
  /** e.g. .rag-inspector/embeddings-cache.json */
  path: string;
  fs?: CacheFs;
  warn?: (message: string) => void;
  now?: () => Date;
}

export interface EmbeddingCacheStats {
  hits: number;
  misses: number;
  entries: number;
  /** Size of the cache file as last read or written. */
  bytes: number;
}

const EntrySchema = z.object({
  embedding: z.array(z.number()).min(1),
  text: z.string(),
  source: z.string().optional(),
  providerId: z.string(),
  dimensions: z.number().int().positive(),
  createdAt: z.string(),
});
type Entry = z.infer<typeof EntrySchema>;

const FileSchema = z.object({ version: z.literal(1), entries: z.record(z.string(), EntrySchema) });

/** sha256(providerId + NUL + text): switching models never returns another model's vector. */
export const cacheKey = (providerId: string, text: string) =>
  createHash("sha256").update(`${providerId}\u0000${text}`).digest("hex");

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * Content-addressed embedding cache (ARCHITECTURE §9.2). Loaded lazily, flushed atomically
 * (write *.tmp, then rename), and a corrupt file is moved aside rather than trusted.
 */
export class EmbeddingCache {
  private entries: Map<string, Entry> | undefined;
  private loading: Promise<Map<string, Entry>> | undefined;
  private dirty = false;
  private hits = 0;
  private misses = 0;
  private bytes = 0;
  private readonly fs: CacheFs;

  constructor(private readonly options: EmbeddingCacheOptions) {
    this.fs = options.fs ?? nodeFs;
  }

  get path() {
    return this.options.path;
  }

  private async load(): Promise<Map<string, Entry>> {
    if (this.entries) return this.entries;
    this.loading ??= this.read().then((entries) => (this.entries = entries));
    return this.loading;
  }

  private async read(): Promise<Map<string, Entry>> {
    let text: string | undefined;
    try {
      text = await this.fs.readFile(this.path);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (text === undefined) return new Map();
    try {
      const parsed = FileSchema.parse(JSON.parse(text));
      this.bytes = Buffer.byteLength(text);
      return new Map(Object.entries(parsed.entries));
    } catch (error) {
      const quarantine = `${this.path}.corrupt-${(this.options.now?.() ?? new Date()).getTime()}`;
      await this.fs.rename(this.path, quarantine);
      this.options.warn?.(
        `Embedding cache ${this.path} is corrupt (${(error as Error).message.split("\n")[0]}); moved to ${quarantine} and starting empty.`,
      );
      return new Map();
    }
  }

  /**
   * One vector per input text, in input order. Misses are de-duplicated and embedded in a single
   * provider call (providers batch requests internally).
   */
  async getOrEmbedMany(
    provider: EmbeddingProvider,
    texts: readonly string[],
    sources?: readonly (string | undefined)[],
  ): Promise<number[][]> {
    const entries = await this.load();
    const keys = texts.map((text) => cacheKey(provider.id, text));
    const pending = new Map<string, number>();
    keys.forEach((key, i) => {
      if (!entries.has(key) && !pending.has(key)) pending.set(key, i);
    });

    if (pending.size > 0) {
      const indices = [...pending.values()];
      const vectors = await provider.embed(
        indices.map((i) => texts[i]!),
        "document",
      );
      const createdAt = (this.options.now?.() ?? new Date()).toISOString();
      indices.forEach((i, n) => {
        const embedding = vectors[n]!;
        entries.set(keys[i]!, {
          embedding,
          text: texts[i]!,
          ...(sources?.[i] !== undefined ? { source: sources[i] } : {}),
          providerId: provider.id,
          dimensions: embedding.length,
          createdAt,
        });
      });
      this.dirty = true;
    }
    this.misses += pending.size;
    this.hits += texts.length - pending.size;
    return keys.map((key) => entries.get(key)!.embedding);
  }

  /** Writes the cache if it changed. The previous file stays intact until the rename. */
  async flush(): Promise<void> {
    if (!this.dirty || !this.entries) return;
    const data = JSON.stringify({ version: 1, entries: Object.fromEntries(this.entries) });
    const tmp = `${this.path}.tmp`;
    await this.fs.mkdir?.(dirname(this.path));
    await this.fs.writeFile(tmp, data);
    await this.fs.rename(tmp, this.path);
    this.dirty = false;
    this.bytes = Buffer.byteLength(data);
  }

  stats(): EmbeddingCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.entries?.size ?? 0,
      bytes: this.bytes,
    };
  }
}
