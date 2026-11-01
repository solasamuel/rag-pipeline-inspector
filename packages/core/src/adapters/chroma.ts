import { AdapterError, EmbeddingError, normaliseScore, partitionCandidates } from "@rpi/shared";
import type { AdapterConfig, DistanceMetric, RetrievedChunk, SearchOptions } from "@rpi/shared";
import { ChromaClient } from "chromadb";
import { z } from "zod";
import type { EmbeddingProvider } from "../embeddings";
import { DEFAULT_CANDIDATE_MULTIPLIER } from "./types";
import type { AdapterCapabilities, SearchContext, VectorStoreAdapter } from "./types";

/** The slice of the chromadb client the adapter uses; injectable for tests. */
export interface ChromaQueryArgs {
  queryEmbeddings?: number[][];
  queryTexts?: string[];
  nResults: number;
  include: ("documents" | "metadatas" | "distances")[];
}

export interface ChromaCollectionLike {
  name: string;
  metadata?: Record<string, unknown> | null | undefined;
  configuration?: {
    hnsw?: { space?: string | null } | null;
    spann?: { space?: string | null } | null;
  } | null;
  query(args: ChromaQueryArgs): Promise<{
    ids: string[][];
    documents: (string | null)[][];
    metadatas: (Record<string, unknown> | null)[][];
    distances: (number | null)[][];
  }>;
}

export interface ChromaClientLike {
  heartbeat(): Promise<unknown>;
  listCollections(): Promise<{ name: string }[]>;
  getCollection(args: { name: string }): Promise<ChromaCollectionLike>;
}

export interface ChromaClientOptions {
  url: URL;
  tenant?: string | undefined;
  database?: string | undefined;
  headers?: Record<string, string> | undefined;
}

export interface ChromaAdapterDeps {
  embeddings: EmbeddingProvider;
  createClient?: (options: ChromaClientOptions) => ChromaClientLike;
}

const OptionsSchema = z.object({
  url: z.url(),
  collection: z.string().min(1),
  tenant: z.string().min(1).optional(),
  database: z.string().min(1).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** "provider" embeds the query with the configured EmbeddingProvider; "server" sends text. */
  embedVia: z.enum(["provider", "server"]).default("provider"),
});

type ChromaOptions = z.infer<typeof OptionsSchema>;

const SPACE_TO_METRIC: Record<string, DistanceMetric> = {
  l2: "l2",
  cosine: "cosine_distance",
  ip: "inner_product",
};

/** Metadata keys that name a chunk's source, in precedence order (ARCHITECTURE §7.2). */
const SOURCE_KEYS = ["source", "filename", "url", "doc_id"] as const;

const START_HINT =
  "Start Chroma (`chroma run --path ./chroma-data` or `docker run -p 8000:8000 chromadb/chroma`) and check options.url.";

function defaultClient({ url, tenant, database, headers }: ChromaClientOptions): ChromaClientLike {
  const ssl = url.protocol === "https:";
  return new ChromaClient({
    host: url.hostname,
    port: Number(url.port || (ssl ? 443 : 8000)),
    ssl,
    ...(tenant ? { tenant } : {}),
    ...(database ? { database } : {}),
    ...(headers ? { headers } : {}),
  }) as unknown as ChromaClientLike;
}

const errorName = (error: unknown) => (error as Error | undefined)?.name ?? "";
const errorMessage = (error: unknown) => (error as Error | undefined)?.message ?? String(error);

function resolveSource(id: string, metadata: Record<string, unknown>): string {
  for (const key of SOURCE_KEYS) {
    const value = metadata[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return id;
}

/** Queries a Chroma collection; Chroma returns distances for every space, never similarities. */
export class ChromaAdapter implements VectorStoreAdapter {
  readonly kind = "chroma" as const;
  name = "Chroma";
  private collection: ChromaCollectionLike | undefined;
  private options: ChromaOptions | undefined;
  private metric: DistanceMetric = "l2";

  constructor(private readonly deps: ChromaAdapterDeps) {}

  private fail(message: string, extra: { hint?: string; cause?: unknown } = {}) {
    return new AdapterError("ADAPTER_CONNECT_FAILED", message, {
      adapterKind: this.kind,
      ...extra,
    });
  }

  async connect(config: AdapterConfig): Promise<void> {
    const parsed = OptionsSchema.safeParse(config.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw this.fail(
        `Adapter "${config.id}": options.${issue.path.join(".")}: ${issue.message}. Expected { url, collection, tenant?, database? }`,
      );
    }
    const options = parsed.data;
    const url = new URL(options.url);
    const client = (this.deps.createClient ?? defaultClient)({
      url,
      tenant: options.tenant,
      database: options.database,
      headers: options.headers,
    });

    try {
      await client.heartbeat();
    } catch (cause) {
      if (/Unauthorized|Forbidden/.test(errorName(cause))) {
        throw this.fail(`Chroma at ${url.host} rejected the credentials`, {
          hint: "Set auth headers in options.headers (e.g. Authorization or X-Chroma-Token).",
          cause,
        });
      }
      throw this.fail(`Cannot reach Chroma at ${url.host}: ${errorMessage(cause)}`, {
        hint: START_HINT,
        cause,
      });
    }

    let collection: ChromaCollectionLike;
    try {
      collection = await client.getCollection({ name: options.collection });
    } catch (cause) {
      if (
        /NotFound/.test(errorName(cause)) ||
        /does not exist|not found/i.test(errorMessage(cause))
      ) {
        const names = await client
          .listCollections()
          .then((list) => list.map((c) => c.name).sort())
          .catch(() => []);
        throw this.fail(
          `Chroma collection "${options.collection}" not found at ${url.host}. Available: ${names.length ? names.join(", ") : "(none)"}`,
          { hint: "Set options.collection to one of the available collections.", cause },
        );
      }
      throw this.fail(
        `Could not open Chroma collection "${options.collection}": ${errorMessage(cause)}`,
        {
          cause,
        },
      );
    }

    const space =
      collection.configuration?.hnsw?.space ??
      collection.configuration?.spann?.space ??
      collection.metadata?.["hnsw:space"] ??
      "l2";
    const metric = SPACE_TO_METRIC[String(space)];
    if (!metric)
      throw this.fail(
        `Chroma collection "${collection.name}" uses unsupported space "${String(space)}"`,
      );

    this.collection = collection;
    this.options = options;
    this.metric = metric;
    this.name = `Chroma (${collection.name})`;
  }

  capabilities(): AdapterCapabilities {
    return { nativeMetric: this.metric, supportsRejected: true, maxTopK: 50 };
  }

  async search(
    query: string,
    options: SearchOptions,
    context?: SearchContext,
  ): Promise<RetrievedChunk[]> {
    const { collection, options: chroma } = this;
    if (!collection || !chroma) {
      throw new AdapterError("RETRIEVAL_FAILED", "Chroma adapter is not connected", {
        adapterKind: this.kind,
      });
    }

    const nResults = options.topK * (options.candidateMultiplier ?? DEFAULT_CANDIDATE_MULTIPLIER);
    const queryInput =
      chroma.embedVia === "server"
        ? { queryTexts: [query] }
        : { queryEmbeddings: await this.deps.embeddings.embed([query], "query") };

    let result: Awaited<ReturnType<ChromaCollectionLike["query"]>>;
    try {
      result = await collection.query({
        ...queryInput,
        nResults,
        include: ["documents", "metadatas", "distances"],
      });
    } catch (cause) {
      const message = errorMessage(cause);
      if (/dimension/i.test(message)) {
        throw new EmbeddingError(
          "EMBEDDING_DIMENSION_MISMATCH",
          `Chroma rejected the query embedding (${this.deps.embeddings.id}): ${message}`,
          {
            hint: "Use the embedding model the collection was built with (set embeddingProvider on this adapter).",
            cause,
          },
        );
      }
      throw new AdapterError("RETRIEVAL_FAILED", `Chroma query failed: ${message}`, {
        adapterKind: this.kind,
        cause,
      });
    }

    const ids = result.ids[0] ?? [];
    const candidates = ids.map((id, i) => {
      const distance = result.distances[0]?.[i] ?? Number.NaN;
      // ip distance is 1 − dot; report the dot product so rawScore matches rawMetric.
      const rawScore = this.metric === "inner_product" ? 1 - distance : distance;
      const metadata = result.metadatas[0]?.[i] ?? {};
      return {
        id,
        text: result.documents[0]?.[i] ?? "",
        source: resolveSource(id, metadata),
        metadata,
        score: normaliseScore(rawScore, this.metric, {
          squared: this.metric === "l2",
          onWarning: context?.warn,
        }),
        rawScore,
        rawMetric: this.metric,
      };
    });
    return partitionCandidates(candidates, options);
  }
}
