import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { AdapterError, EmbeddingError, normaliseScore, partitionCandidates } from "@rpi/shared";
import type { AdapterConfig, RetrievedChunk, SearchOptions } from "@rpi/shared";
import { z } from "zod";
import type { EmbeddingCache, EmbeddingProvider } from "../embeddings";
import { BruteForceIndex } from "./brute-force-index";
import type { IndexedChunk } from "./brute-force-index";
import { chunkText } from "./chunker";
import { DEFAULT_CANDIDATE_MULTIPLIER } from "./types";
import type { AdapterCapabilities, SearchContext, VectorStoreAdapter } from "./types";

export interface FileDirectoryAdapterDeps {
  embeddings: EmbeddingProvider;
  cache: EmbeddingCache;
  /** Base for a relative `options.root`. */
  cwd: string;
}

const OptionsSchema = z.object({
  root: z.string().min(1),
  include: z.array(z.string().min(1)).min(1).default(["**/*.txt", "**/*.md"]),
  chunking: z
    .object({
      minChars: z.number().int().positive().default(100),
      maxChars: z.number().int().positive().default(500),
    })
    .prefault({}),
  maxFileBytes: z
    .number()
    .int()
    .positive()
    .default(5 * 1024 * 1024),
});

type FileDirectoryOptions = z.infer<typeof OptionsSchema>;

const EXTENSIONS = new Set([".txt", ".md"]);

/** Minimal glob: `**` spans directories, `*` and `?` stay within one path segment. */
export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (ch === "*") pattern += "[^/]*";
    else if (ch === "?") pattern += "[^/]";
    else pattern += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

const fail = (message: string, cause?: unknown) =>
  new AdapterError("ADAPTER_CONNECT_FAILED", message, { adapterKind: "file-directory", cause });

/**
 * Indexes .txt/.md files under a root directory (ARCHITECTURE §7.5). Files are read only from
 * inside root, symlinks included; chunks are embedded through the content-addressed cache.
 */
export class FileDirectoryAdapter implements VectorStoreAdapter {
  readonly kind = "file-directory" as const;
  name = "File directory";
  private index: BruteForceIndex | undefined;
  private options: FileDirectoryOptions | undefined;
  private root: string | undefined;
  private skipped: string[] = [];

  constructor(private readonly deps: FileDirectoryAdapterDeps) {}

  /** Files skipped during the last scan, and why. */
  get warnings(): readonly string[] {
    return this.skipped;
  }

  async connect(config: AdapterConfig): Promise<void> {
    const parsed = OptionsSchema.safeParse(config.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw fail(
        `Adapter "${config.id}": options.${issue.path.join(".")}: ${issue.message}. Expected { root, include?, chunking? }`,
      );
    }
    const configured = isAbsolute(parsed.data.root)
      ? parsed.data.root
      : resolve(this.deps.cwd, parsed.data.root);
    let root: string;
    try {
      root = await realpath(configured);
      if (!(await stat(root)).isDirectory()) throw new Error("not a directory");
    } catch (cause) {
      throw fail(`Cannot read directory ${configured}: ${(cause as Error).message}`, cause);
    }
    this.options = parsed.data;
    this.root = root;
    this.name = `File directory (${parsed.data.root})`;
    await this.reindex();
  }

  /** Re-scans root. Unchanged chunks come from the cache, so only new text is embedded. */
  async reindex(): Promise<void> {
    const { root, options } = this;
    if (!root || !options) throw fail("File directory adapter is not connected");
    const skipped: string[] = [];
    const files = await this.scan(root, options, skipped);

    const chunks: Omit<IndexedChunk, "embedding">[] = [];
    for (const { path, text } of files) {
      chunkText(text, options.chunking).forEach((chunk, ordinal) => {
        chunks.push({
          id: `${path}#${ordinal}`,
          text: chunk.text,
          source: path,
          metadata: { path, ordinal, charStart: chunk.charStart, charEnd: chunk.charEnd },
        });
      });
    }
    const vectors = await this.deps.cache.getOrEmbedMany(
      this.deps.embeddings,
      chunks.map((c) => c.text),
      chunks.map((c) => c.source),
    );
    await this.deps.cache.flush();
    this.index = new BruteForceIndex(chunks.map((c, i) => ({ ...c, embedding: vectors[i]! })));
    this.skipped = skipped;
  }

  private async scan(root: string, options: FileDirectoryOptions, skipped: string[]) {
    // Paths are matched relative to root, so a pattern that escapes it could never match; say so.
    const escapes = (glob: string) => isAbsolute(glob) || glob.split("/").includes("..");
    for (const glob of options.include.filter(escapes)) {
      skipped.push(`Ignored include pattern "${glob}": it points outside root`);
    }
    const include = options.include.filter((g) => !escapes(g)).map(globToRegExp);
    const files: { path: string; text: string }[] = [];
    const visited = new Set<string>();

    const walk = async (dir: string) => {
      if (visited.has(dir)) return;
      visited.add(dir);
      let entries: Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (cause) {
        skipped.push(`Skipped ${relative(root, dir) || "."}: ${(cause as Error).message}`);
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        const full = join(dir, entry.name);
        const rel = relative(root, full).split(sep).join("/");
        if (entry.name.startsWith(".")) {
          skipped.push(`Skipped hidden path ${rel}${entry.isDirectory() ? "/" : ""}`);
          continue;
        }
        let target = full;
        if (entry.isSymbolicLink()) {
          try {
            target = await realpath(full);
          } catch {
            skipped.push(`Skipped ${rel}: broken symlink`);
            continue;
          }
          if (target !== root && !target.startsWith(root + sep)) {
            skipped.push(`Skipped ${rel}: symlink points outside root`);
            continue;
          }
        }
        const info = await stat(target);
        if (info.isDirectory()) {
          await walk(target);
          continue;
        }
        if (!info.isFile()) continue;
        const extension = entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase();
        if (!EXTENSIONS.has(extension)) {
          skipped.push(`Skipped ${rel}: only .txt and .md files are indexed`);
          continue;
        }
        if (!include.some((glob) => glob.test(rel))) continue;
        if (info.size > options.maxFileBytes) {
          skipped.push(`Skipped ${rel}: larger than ${megabytes(options.maxFileBytes)}`);
          continue;
        }
        files.push({ path: rel, text: await readFile(target, "utf8") });
      }
    };
    await walk(root);
    return files;
  }

  capabilities(): AdapterCapabilities {
    return {
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
      ...(this.index?.size ? { embeddingDimensions: this.index.dimensions } : {}),
    };
  }

  async search(
    query: string,
    options: SearchOptions,
    context?: SearchContext,
  ): Promise<RetrievedChunk[]> {
    const index = this.index;
    if (!index)
      throw new AdapterError("RETRIEVAL_FAILED", "File directory adapter is not connected", {
        adapterKind: this.kind,
      });
    for (const warning of this.skipped) context?.warn(warning);
    if (index.size === 0) {
      context?.warn(`No .txt or .md files found under ${this.options!.root}.`);
      return [];
    }

    const [vector] = await this.deps.embeddings.embed([query], "query");
    if (!vector || vector.length !== index.dimensions) {
      throw new EmbeddingError(
        "EMBEDDING_DIMENSION_MISMATCH",
        `Query embedding (${this.deps.embeddings.id}) has ${vector?.length ?? 0} dimensions but the indexed chunks have ${index.dimensions}`,
      );
    }
    const limit = options.topK * (options.candidateMultiplier ?? DEFAULT_CANDIDATE_MULTIPLIER);
    const candidates = index.search(vector, limit).map(({ chunk, similarity }) => ({
      id: chunk.id,
      text: chunk.text,
      source: chunk.source,
      metadata: chunk.metadata,
      score: normaliseScore(similarity, "cosine_similarity", { onWarning: context?.warn }),
      rawScore: similarity,
      rawMetric: "cosine_similarity" as const,
    }));
    return partitionCandidates(candidates, options);
  }
}
