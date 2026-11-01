import { isAbsolute, resolve } from "node:path";
import { AdapterError, EmbeddingError, normaliseScore, partitionCandidates } from "@rpi/shared";
import type { AdapterConfig, RetrievedChunk, SearchOptions } from "@rpi/shared";
import { z } from "zod";
import type { EmbeddingProvider } from "../embeddings";
import { BruteForceIndex } from "./brute-force-index";
import type { IndexedChunk } from "./brute-force-index";
import { DEFAULT_CANDIDATE_MULTIPLIER } from "./types";
import type { AdapterCapabilities, SearchContext, VectorStoreAdapter } from "./types";

export interface InMemoryAdapterDeps {
  embeddings: EmbeddingProvider;
  readFile: (path: string) => Promise<string>;
  /** Base for relative `options.path`. */
  cwd: string;
}

const OptionsSchema = z.object({ path: z.string().min(1) });

const ChunkSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  source: z.string(),
  embedding: z.array(z.number()).min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const fail = (message: string, cause?: unknown) =>
  new AdapterError("ADAPTER_CONNECT_FAILED", message, { adapterKind: "in-memory", cause });

/** Parses and validates an in-memory store file: Array<{ id, text, source, embedding, metadata? }>. */
export function parseInMemoryStore(text: string, path: string): IndexedChunk[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (cause) {
    throw fail(`${path} is not valid JSON: ${(cause as Error).message}`, cause);
  }
  if (!Array.isArray(data))
    throw fail(`${path}: expected an array of { id, text, source, embedding } objects`);

  const chunks: IndexedChunk[] = [];
  const ids = new Set<string>();
  data.forEach((item, i) => {
    const parsed = ChunkSchema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw fail(`${path}: item ${i}: ${issue.path.join(".")}: ${issue.message}`);
    }
    const { embedding, id } = parsed.data;
    const expected = chunks[0]?.embedding.length ?? embedding.length;
    if (embedding.length !== expected) {
      throw fail(`${path}: item ${i} has ${embedding.length} dimensions, expected ${expected}`);
    }
    if (embedding.every((x) => x === 0))
      throw fail(`${path}: item ${i} has a zero embedding vector`);
    if (ids.has(id)) throw fail(`${path}: duplicate id "${id}" at item ${i}`);
    ids.add(id);
    chunks.push({ ...parsed.data, metadata: parsed.data.metadata ?? {} });
  });
  return chunks;
}

/** Loads pre-embedded chunks from a JSON file; no external database needed. */
export class InMemoryAdapter implements VectorStoreAdapter {
  readonly name = "In-memory JSON";
  readonly kind = "in-memory" as const;
  private index: BruteForceIndex | undefined;

  constructor(private readonly deps: InMemoryAdapterDeps) {}

  get size() {
    return this.index?.size ?? 0;
  }

  async connect(config: AdapterConfig): Promise<void> {
    const options = OptionsSchema.safeParse(config.options);
    if (!options.success)
      throw fail(`Adapter "${config.id}": options.path must be the path to a JSON file`);
    const path = isAbsolute(options.data.path)
      ? options.data.path
      : resolve(this.deps.cwd, options.data.path);
    let text: string;
    try {
      text = await this.deps.readFile(path);
    } catch (cause) {
      throw fail(`Cannot read ${path}: ${(cause as Error).message}`, cause);
    }
    this.index = new BruteForceIndex(parseInMemoryStore(text, path));
  }

  capabilities(): AdapterCapabilities {
    return {
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
      ...(this.index ? { embeddingDimensions: this.index.dimensions } : {}),
    };
  }

  async search(
    query: string,
    options: SearchOptions,
    context?: SearchContext,
  ): Promise<RetrievedChunk[]> {
    const index = this.index;
    if (!index)
      throw new AdapterError("RETRIEVAL_FAILED", "In-memory adapter is not connected", {
        adapterKind: this.kind,
      });

    const [vector] = await this.deps.embeddings.embed([query], "query");
    if (!vector || vector.length !== index.dimensions) {
      throw new EmbeddingError(
        "EMBEDDING_DIMENSION_MISMATCH",
        `Query embedding (${this.deps.embeddings.id}) has ${vector?.length ?? 0} dimensions but the store's chunks have ${index.dimensions}`,
        {
          hint: "Use the embedding model the store was built with (set embeddingProvider on this adapter).",
        },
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
