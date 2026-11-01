import { PostgrestClient } from "@supabase/postgrest-js";
import { AdapterError, EmbeddingError, normaliseScore, partitionCandidates } from "@rpi/shared";
import type { AdapterConfig, RetrievedChunk, SearchOptions } from "@rpi/shared";
import { z } from "zod";
import type { EmbeddingProvider } from "../embeddings";
import { resolveSource } from "./source";
import { DEFAULT_CANDIDATE_MULTIPLIER } from "./types";
import type { AdapterCapabilities, SearchContext, VectorStoreAdapter } from "./types";

export interface SupabaseAdapterDeps {
  embeddings: EmbeddingProvider;
  fetch?: typeof globalThis.fetch;
}

const OptionsSchema = z.object({
  url: z.url(),
  key: z.string().min(1),
  rpcName: z.string().min(1).default("match_documents"),
  embeddingDimensions: z.number().int().positive(),
  /** clamp: max(0, sim) (default, parity with Chroma cosine); rescale: (sim + 1) / 2. */
  scoreMapping: z.enum(["clamp", "rescale"]).default("clamp"),
});

type SupabaseOptions = z.infer<typeof OptionsSchema>;

interface MatchRow {
  id: string | number;
  content: string | null;
  metadata: Record<string, unknown> | null;
  similarity: number | null;
}

interface PostgrestFailure {
  code?: string;
  message: string;
  details?: string | null;
  hint?: string | null;
}

const SQL_HINT =
  "Install sql/match_documents.sql in the Supabase SQL editor (set vector(N) to your embedding dimension) or set options.rpcName.";

const SERVICE_ROLE_WARNING =
  "Supabase adapter is using a service-role key, which bypasses row-level security. Use the anon key with an RLS read policy on documents.";

/** True for legacy service_role JWTs and new-style sb_secret_ keys. */
export function isServiceRoleKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    return (
      (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { role?: unknown })
        .role === "service_role"
    );
  } catch {
    return false;
  }
}

/** Calls a pgvector match function through PostgREST; thresholding happens here, not in SQL. */
export class SupabaseAdapter implements VectorStoreAdapter {
  readonly kind = "supabase" as const;
  readonly name = "Supabase pgvector";
  private client: PostgrestClient | undefined;
  private options: SupabaseOptions | undefined;
  private warnings: string[] = [];

  constructor(private readonly deps: SupabaseAdapterDeps) {}

  async connect(config: AdapterConfig): Promise<void> {
    const parsed = OptionsSchema.safeParse(config.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new AdapterError(
        "ADAPTER_CONNECT_FAILED",
        `Adapter "${config.id}": options.${issue.path.join(".")}: ${issue.message}. Expected { url, key, embeddingDimensions, rpcName?, scoreMapping? }`,
        { adapterKind: this.kind },
      );
    }
    const options = parsed.data;
    const client = new PostgrestClient(`${options.url.replace(/\/+$/, "")}/rest/v1`, {
      headers: { apikey: options.key, Authorization: `Bearer ${options.key}` },
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
    });

    // Connectivity, credentials and function signature in one call.
    await this.match(
      client,
      options,
      new Array<number>(options.embeddingDimensions).fill(0),
      1,
      "connect",
    );

    this.client = client;
    this.options = options;
    this.warnings = isServiceRoleKey(options.key) ? [SERVICE_ROLE_WARNING] : [];
  }

  capabilities(): AdapterCapabilities {
    return {
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
      ...(this.options ? { embeddingDimensions: this.options.embeddingDimensions } : {}),
    };
  }

  async search(
    query: string,
    options: SearchOptions,
    context?: SearchContext,
  ): Promise<RetrievedChunk[]> {
    const { client, options: supabase } = this;
    if (!client || !supabase) {
      throw new AdapterError("RETRIEVAL_FAILED", "Supabase adapter is not connected", {
        adapterKind: this.kind,
      });
    }
    for (const warning of this.warnings) context?.warn(warning);

    const [vector] = await this.deps.embeddings.embed([query], "query");
    if (!vector || vector.length !== supabase.embeddingDimensions) {
      throw new EmbeddingError(
        "EMBEDDING_DIMENSION_MISMATCH",
        `Query embedding (${this.deps.embeddings.id}) has ${vector?.length ?? 0} dimensions but options.embeddingDimensions is ${supabase.embeddingDimensions}`,
        {
          hint: "Use the embedding model the table was built with (set embeddingProvider on this adapter).",
        },
      );
    }

    const count = options.topK * (options.candidateMultiplier ?? DEFAULT_CANDIDATE_MULTIPLIER);
    const rows = await this.match(client, supabase, vector, count, "search");
    const candidates = rows.map((row) => {
      const id = String(row.id);
      const metadata = row.metadata ?? {};
      const similarity = row.similarity ?? Number.NaN;
      return {
        id,
        text: row.content ?? "",
        source: resolveSource(id, metadata),
        metadata,
        score: normaliseScore(
          similarity,
          // (s + 1) / 2 is the inner-product mapping; cosine similarity never exceeds |1|.
          supabase.scoreMapping === "rescale" ? "inner_product" : "cosine_similarity",
          { onWarning: context?.warn },
        ),
        rawScore: similarity,
        rawMetric: "cosine_similarity" as const,
      };
    });
    return partitionCandidates(candidates, options);
  }

  private async match(
    client: PostgrestClient,
    options: SupabaseOptions,
    queryEmbedding: number[],
    matchCount: number,
    stage: "connect" | "search",
  ): Promise<MatchRow[]> {
    // match_threshold -1 (not 0) so negative similarities come back as rejected chunks (§13, D-04).
    const { data, error } = (await client.rpc(
      options.rpcName as never,
      {
        query_embedding: queryEmbedding,
        match_threshold: -1,
        match_count: matchCount,
      } as never,
    )) as { data: MatchRow[] | null; error: PostgrestFailure | null };
    if (error) throw this.toError(error, options, stage);
    return data ?? [];
  }

  private toError(error: PostgrestFailure, options: SupabaseOptions, stage: "connect" | "search") {
    const host = new URL(options.url).host;
    const code = stage === "connect" ? "ADAPTER_CONNECT_FAILED" : "RETRIEVAL_FAILED";
    if (error.code === "PGRST202") {
      return new AdapterError(
        code,
        `Supabase function "${options.rpcName}" not found at ${host}: ${error.message}`,
        { adapterKind: this.kind, hint: SQL_HINT },
      );
    }
    if (/dimension/i.test(error.message)) {
      return new EmbeddingError(
        "EMBEDDING_DIMENSION_MISMATCH",
        `Supabase rejected a ${options.embeddingDimensions}-dimension embedding: ${error.message}`,
        {
          hint: "Make options.embeddingDimensions, the vector(N) in match_documents and your embedding model agree.",
        },
      );
    }
    if (
      /api key|jwt|unauthori[sz]ed|permission denied/i.test(error.message) ||
      error.code === "PGRST301"
    ) {
      return new AdapterError(code, `Supabase at ${host} rejected the key: ${error.message}`, {
        adapterKind: this.kind,
        hint: "Use the project's anon key (Settings → API) with an RLS read policy on documents.",
      });
    }
    if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(error.message)) {
      return new AdapterError(code, `Cannot reach Supabase at ${host}: ${error.message}`, {
        adapterKind: this.kind,
        hint: "Check options.url (https://<project>.supabase.co) and your network connection.",
      });
    }
    return new AdapterError(code, `Supabase ${stage} failed: ${error.message}`, {
      adapterKind: this.kind,
      ...(error.hint ? { hint: error.hint } : {}),
    });
  }
}
