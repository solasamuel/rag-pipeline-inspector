import { LIMITS } from "@rpi/shared";
import type { PackDropReason, StageHit } from "@rpi/shared";
import { z } from "zod";
import { RemoteProtocolError } from "./types";
import type { RemoteCandidate, RemoteHealth, RemotePipelineProfile } from "./types";

// The JALINGO inspection API, version 1.x (docs/jalingo-inspection-api-requirements.md).
// Unknown members are ignored, so a newer minor version is accepted.

const MAX_CANDIDATES = 200;
const MAX_CHUNK_CHARS = 100_000;
const PROFILE_ID = "jalingo-v1";
/** The inspector's budget limit: every budget a run records is a whole number from 1 to this. */
const BUDGET_MAX = LIMITS.budgetTokensMax;

const finite = z.number().refine(Number.isFinite, "must be a finite number");
const count = z.number().int().nonnegative();
const id = z.string().min(1).max(512);

// A stage limit of 0 is accepted, as in StageDescriptorSchema: declared but not in use, as a
// keyword-only build reports its vector stage.
const HealthSchema = z.object({
  api_version: z.string(),
  index_version: z.string().min(1),
  embedding_model: z.string().optional(),
  pipeline: z.object({
    keyword: z.object({ engine: z.string().optional(), metric: z.literal("bm25"), limit: count }),
    vector: z.object({ metric: z.literal("cosine"), limit: count }),
    fusion: z.object({
      method: z.literal("rrf"),
      k: z.number().int().positive().optional(),
      boosts: z.array(z.string()),
      final: z.string().optional(),
    }),
    pack: z
      .object({
        strategy: z.enum(["greedy_skip", "greedy_stop"]),
        overhead_tokens: count,
        tokeniser: z.string().optional(),
        default_budget: z.number().int().positive(),
        min_budget: z.number().int().positive(),
        max_budget: z.number().int().positive(),
      })
      .refine(
        (p) => p.min_budget <= p.default_budget && p.default_budget <= p.max_budget,
        "budgets must satisfy min_budget ≤ default_budget ≤ max_budget",
      ),
  }),
  corpus: z.object({ kind: z.string(), id: z.string() }).optional(),
});

const SearchSchema = z.object({
  api_version: z.string(),
  index_version: z.string().min(1),
  query: z.string(),
  // Held to 1..BUDGET_MAX in parseSearch, with a message naming the range.
  budget_tokens: finite,
  tokens_used: count,
  keyword: z.array(z.object({ chunk_id: id, rank: z.number().int().positive(), bm25: finite })),
  vector: z.array(z.object({ chunk_id: id, rank: z.number().int().positive(), cosine: finite })),
  fused: z
    .array(z.object({ chunk_id: id, rrf: finite, link_boost: finite, final: finite }))
    .max(MAX_CANDIDATES),
  packed: z.array(z.object({ chunk_id: id, tokens: count, running_total: count })),
  dropped: z.array(z.object({ chunk_id: id, reason: z.string() })),
  chunks: z
    .record(
      z.string(),
      z.object({
        text: z.string().max(MAX_CHUNK_CHARS).optional(),
        path: z.string().optional(),
        heading_path: z.union([z.array(z.string()), z.string()]).optional(),
        tags: z.array(z.string()).optional(),
        hash: z.string().optional(),
        tokens: count.optional(),
      }),
    )
    .optional(),
});

const KNOWN_REASONS: readonly PackDropReason[] = ["budget", "duplicate", "filtered", "other"];

/** Paths only, never values: a response may contain note text. */
function schemaFailure(error: z.ZodError): RemoteProtocolError {
  const paths = [
    ...new Set(error.issues.map((issue) => issue.path.map(String).join(".") || "(root)")),
  ];
  const shown = paths.slice(0, 3).join(", ");
  const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
  return new RemoteProtocolError(
    `The response does not match profile ${PROFILE_ID} at ${shown}${more}`,
    `The API may be newer than profile ${PROFILE_ID}; check apiVersion and the inspection API version`,
  );
}

function parse<T extends z.ZodType>(schema: T, json: unknown): z.output<T> {
  const result = schema.safeParse(json);
  if (!result.success) throw schemaFailure(result.error);
  return result.data;
}

const idList = (ids: readonly string[], max = 5) =>
  ids.length > max
    ? `${ids.slice(0, max).join(", ")} and ${ids.length - max} more`
    : ids.join(", ");

export const jalingoV1: RemotePipelineProfile = {
  id: PROFILE_ID,
  apiMajor: "1",
  paths: { health: "/inspect/v1/health", search: "/inspect/v1/search" },

  apiVersionOf(json) {
    const version = (json as { api_version?: unknown } | null)?.api_version;
    return typeof version === "string" ? version : undefined;
  },

  buildSearchBody(query, budgetTokens) {
    return budgetTokens === undefined
      ? { query, include_text: true }
      : { query, budget: budgetTokens, include_text: true };
  },

  parseHealth(json): RemoteHealth {
    const health = parse(HealthSchema, json);
    const { keyword, vector, fusion, pack } = health.pipeline;
    // A run at the default or minimum budget must be one the inspector can record, so either
    // above the limit fails here, at connect. A larger max only narrows the slider's range.
    const over = (
      [
        ["min_budget", pack.min_budget],
        ["default_budget", pack.default_budget],
      ] as const
    ).filter(([, value]) => value > BUDGET_MAX);
    if (over.length > 0) {
      const fields = over
        .map(([field, value]) => `pipeline.pack.${field} (${value})`)
        .join(" and ");
      throw new RemoteProtocolError(
        `The pipeline's ${fields} ${over.length > 1 ? "are" : "is"} above the inspector's budget limit of ${BUDGET_MAX} tokens`,
        `Set ${over.map(([field]) => field).join(" and ")} to ${BUDGET_MAX} or less on the inspection API`,
      );
    }
    const engine = keyword.engine ? `${keyword.engine.toUpperCase()} ` : "";
    return {
      apiVersion: health.api_version,
      indexVersion: health.index_version,
      stages: [
        {
          id: "keyword",
          kind: "keyword",
          label: `Keyword (${engine}BM25)`,
          metric: "bm25",
          better: "lower",
          limit: keyword.limit,
        },
        {
          id: "vector",
          kind: "vector",
          label: "Vector (cosine)",
          metric: "cosine_similarity",
          better: "higher",
          limit: vector.limit,
        },
      ],
      fusion: {
        method: "rrf",
        ...(fusion.k !== undefined ? { k: fusion.k } : {}),
        boosts: fusion.boosts,
      },
      pack: { strategy: pack.strategy, overheadTokens: pack.overhead_tokens },
      budget: {
        unit: "tokens",
        default: pack.default_budget,
        min: pack.min_budget,
        max: Math.min(pack.max_budget, BUDGET_MAX),
      },
      ...(health.embedding_model !== undefined ? { embeddingModel: health.embedding_model } : {}),
      ...(pack.tokeniser !== undefined ? { tokeniser: pack.tokeniser } : {}),
      ...(health.corpus ? { corpus: health.corpus } : {}),
    };
  },

  parseSearch(json, warn) {
    const body = parse(SearchSchema, json);
    const budget = body.budget_tokens;
    if (!Number.isInteger(budget) || budget < 1 || budget > BUDGET_MAX) {
      throw new RemoteProtocolError(
        `The response's budget_tokens of ${budget} is not a whole number from 1 to ${BUDGET_MAX}`,
        "The inspection API must echo the budget it packed to, within the range its health document declares",
      );
    }

    const fusedIds = body.fused.map((f) => f.chunk_id);
    const fusedSet = new Set(fusedIds);
    if (fusedSet.size !== fusedIds.length) {
      const repeated = [...new Set(fusedIds.filter((x, i) => fusedIds.indexOf(x) !== i))];
      throw new RemoteProtocolError(
        `The response repeats chunk ids in fused[]: ${idList(repeated)}`,
      );
    }
    for (const [list, entries] of [
      ["keyword", body.keyword],
      ["vector", body.vector],
      ["packed", body.packed],
      ["dropped", body.dropped],
    ] as const) {
      const stray = entries.map((e) => e.chunk_id).filter((x) => !fusedSet.has(x));
      if (stray.length > 0) {
        throw new RemoteProtocolError(
          `The response lists chunk ids in ${list}[] that are not in fused[]: ${idList(stray)}`,
        );
      }
    }
    const incomplete = fusedIds.filter((x) => {
      const chunk = body.chunks?.[x];
      return chunk?.text === undefined || chunk.path === undefined || chunk.tokens === undefined;
    });
    if (incomplete.length > 0) {
      throw new RemoteProtocolError(
        `${incomplete.length} fused chunk${incomplete.length === 1 ? " has" : "s have"} no text, path or token count`,
        "The inspection API must be called with include_text and return chunks{} with text, path and tokens for every fused chunk",
      );
    }

    const hits = new Map<string, StageHit[]>();
    const addHit = (chunkId: string, hit: StageHit) =>
      hits.set(chunkId, [...(hits.get(chunkId) ?? []), hit]);
    for (const k of body.keyword)
      addHit(k.chunk_id, { stage: "keyword", rank: k.rank, rawScore: k.bm25 });
    for (const v of body.vector)
      addHit(v.chunk_id, { stage: "vector", rank: v.rank, rawScore: v.cosine });

    const packed = new Map(body.packed.map((p, i) => [p.chunk_id, { ...p, order: i + 1 }]));
    const dropped = new Map(body.dropped.map((d) => [d.chunk_id, d.reason]));
    const unknownReasons = new Set<string>();
    const undecided: string[] = [];

    const candidates = body.fused.map((f): RemoteCandidate => {
      const chunk = body.chunks![f.chunk_id]!;
      const inPack = packed.get(f.chunk_id);
      let pack: RemoteCandidate["pack"];
      if (inPack) {
        pack = { decision: "packed", order: inPack.order, runningTotal: inPack.running_total };
      } else {
        const remoteReason = dropped.get(f.chunk_id);
        if (remoteReason === undefined) undecided.push(f.chunk_id);
        const known = KNOWN_REASONS.find((r) => r === remoteReason);
        if (remoteReason !== undefined && !known) unknownReasons.add(remoteReason);
        pack = {
          decision: "dropped",
          reason: known ?? "other",
          remoteReason: remoteReason ?? "",
        };
      }
      return {
        id: f.chunk_id,
        text: chunk.text!,
        path: chunk.path!,
        headingPath:
          typeof chunk.heading_path === "string"
            ? [chunk.heading_path]
            : (chunk.heading_path ?? []),
        tags: chunk.tags ?? [],
        hash: chunk.hash ?? "",
        tokens: inPack?.tokens ?? chunk.tokens!,
        hits: hits.get(f.chunk_id) ?? [],
        fusion: { base: f.rrf, boosts: [{ name: "link", value: f.link_boost }], final: f.final },
        pack,
      };
    });

    if (unknownReasons.size > 0) {
      warn(
        `The pipeline dropped chunks for a reason this profile does not know (${[...unknownReasons].join(", ")}); shown as "other"`,
      );
    }
    if (undecided.length > 0) {
      warn(
        `The pipeline listed ${idList(undecided)} in fused[] but in neither packed[] nor dropped[]; treated as dropped`,
      );
    }

    return {
      apiVersion: body.api_version,
      indexVersion: body.index_version,
      query: body.query,
      budgetTokens: body.budget_tokens,
      tokensUsed: body.tokens_used,
      stageCounts: { keyword: body.keyword.length, vector: body.vector.length },
      candidates,
    };
  },
};
