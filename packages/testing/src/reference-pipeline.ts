import { packToBudget } from "@rpi/shared";
import type { PackRule, RetrievedChunk } from "@rpi/shared";
import corpusJson from "../../../fixtures/remote-pipeline/corpus.json" with { type: "json" };

/** One heading-level chunk of the seeded corpus (TD-REMOTE-CORPUS). Token counts are fixed. */
export interface SeededChunk {
  id: string;
  path: string;
  headingPath: string[];
  tags: string[];
  tokens: number;
  text: string;
  hash: string;
  /** Chunks this one links to; the link boost follows these edges. */
  links: string[];
  /** Set on a copy: dropped as a duplicate when the original is fused above it. */
  duplicateOf?: string;
}

/** A scripted query: its keyword list as [id, bm25] and vector list as [id, cosine], best first. */
export interface SeededQuery {
  query: string;
  scenario: string;
  keyword: [string, number][];
  vector: [string, number][];
}

export interface SeededCorpus {
  corpus: { kind: string; id: string };
  indexVersion: string;
  embeddingModel: string;
  tokeniser: string;
  pipeline: {
    keywordLimit: number;
    vectorLimit: number;
    rrfK: number;
    linkBoost: number;
    /** A chunk linked from one of this many top candidates (by base RRF) gets the boost. */
    linkSources: number;
    pack: PackRule & { defaultBudget: number; minBudget: number; maxBudget: number };
  };
  chunks: SeededChunk[];
  queries: SeededQuery[];
}

export const SEEDED_CORPUS = corpusJson as unknown as SeededCorpus;
export const SEEDED_QUERIES: readonly SeededQuery[] = SEEDED_CORPUS.queries;

/**
 * A keyword-only build of the seeded pipeline: the vector stage is declared with limit 0, so
 * health reports it and every search returns an empty vector list.
 */
export function keywordOnlyRemoteCorpus(): SeededCorpus {
  const corpus = structuredClone(SEEDED_CORPUS);
  corpus.pipeline.vectorLimit = 0;
  return corpus;
}

export const JALINGO_API_VERSION = "1.1";
const RRF_K = 60;

/** Reciprocal rank fusion over 1-based ranks, one per list; an absent rank contributes nothing. */
export function reciprocalRank(ranks: readonly (number | undefined)[], k = RRF_K): number {
  let sum = 0;
  for (const rank of ranks) if (rank !== undefined) sum += 1 / (k + rank);
  return sum;
}

/** The jalingo-v1 health document for a corpus (docs/jalingo-inspection-api-requirements.md §2). */
export function referenceHealth(corpus: SeededCorpus) {
  const { pipeline } = corpus;
  return {
    api_version: JALINGO_API_VERSION,
    index_version: corpus.indexVersion,
    embedding_model: corpus.embeddingModel,
    pipeline: {
      keyword: { engine: "fts5", metric: "bm25", limit: pipeline.keywordLimit },
      vector: { metric: "cosine", limit: pipeline.vectorLimit },
      fusion: { method: "rrf", k: pipeline.rrfK, boosts: ["link"], final: "rrf + link_boost" },
      pack: {
        strategy: pipeline.pack.strategy,
        overhead_tokens: pipeline.pack.overheadTokens,
        tokeniser: corpus.tokeniser,
        default_budget: pipeline.pack.defaultBudget,
        min_budget: pipeline.pack.minBudget,
        max_budget: pipeline.pack.maxBudget,
      },
    },
    corpus: corpus.corpus,
  };
}

export interface WireChunk {
  text: string;
  path: string;
  heading_path: string[];
  tags: string[];
  hash: string;
  tokens: number;
}

export interface WireSearchResponse {
  api_version: string;
  index_version: string;
  query: string;
  budget_tokens: number;
  tokens_used: number;
  keyword: { chunk_id: string; rank: number; bm25: number }[];
  vector: { chunk_id: string; rank: number; cosine: number }[];
  fused: { chunk_id: string; rrf: number; link_boost: number; final: number }[];
  packed: { chunk_id: string; tokens: number; running_total: number }[];
  dropped: { chunk_id: string; reason: string }[];
  chunks: Record<string, WireChunk>;
}

/**
 * Runs a scripted query through the profile's arithmetic (ARCHITECTURE §18.14): RRF with k = 60
 * over the keyword and vector lists, a link boost for chunks linked from the top candidates,
 * fused order by final score then chunk id, duplicate drops, then the shared packer. An unknown
 * query returns empty lists. Pure: no clock, no randomness.
 */
export function referenceSearch(
  corpus: SeededCorpus,
  query: string,
  budget: number = corpus.pipeline.pack.defaultBudget,
): WireSearchResponse {
  const { pipeline } = corpus;
  const scripted = corpus.queries.find((q) => q.query === query);
  const keyword = (scripted?.keyword ?? []).slice(0, pipeline.keywordLimit);
  const vector = (scripted?.vector ?? []).slice(0, pipeline.vectorLimit);
  const byId = new Map(corpus.chunks.map((c) => [c.id, c]));
  const keywordRank = new Map(keyword.map(([id], i) => [id, i + 1]));
  const vectorRank = new Map(vector.map(([id], i) => [id, i + 1]));
  const ids = [...new Set([...keyword.map(([id]) => id), ...vector.map(([id]) => id)])];

  const rrf = new Map(
    ids.map((id) => [id, reciprocalRank([keywordRank.get(id), vectorRank.get(id)], pipeline.rrfK)]),
  );
  const byScore = (score: Map<string, number>) => (a: string, b: string) =>
    score.get(b)! - score.get(a)! || (a < b ? -1 : a > b ? 1 : 0);
  const sources = [...ids].sort(byScore(rrf)).slice(0, pipeline.linkSources);
  const boost = new Map(
    ids.map((id) => [
      id,
      sources.some((s) => s !== id && byId.get(s)!.links.includes(id)) ? pipeline.linkBoost : 0,
    ]),
  );
  const final = new Map(ids.map((id) => [id, rrf.get(id)! + boost.get(id)!]));
  const fused = [...ids].sort(byScore(final));

  const candidates: RetrievedChunk[] = fused.map((id, i) => {
    const chunk = byId.get(id)!;
    const original = chunk.duplicateOf;
    const duplicate =
      original !== undefined && fused.indexOf(original) !== -1 && fused.indexOf(original) < i;
    return {
      id,
      text: chunk.text,
      score: 0,
      rawScore: final.get(id)!,
      rawMetric: "rank_fusion",
      rank: i + 1,
      source: chunk.path,
      metadata: {},
      rejected: true,
      provenance: {
        hits: [{ stage: "fused", rank: i + 1, rawScore: final.get(id)! }],
        fusion: {
          method: "rrf",
          base: rrf.get(id)!,
          boosts: [],
          final: final.get(id)!,
          rank: i + 1,
        },
        pack: {
          decision: "dropped",
          tokens: chunk.tokens,
          reason: duplicate ? "duplicate" : "budget",
        },
      },
    };
  });
  const decided = packToBudget(candidates, budget, pipeline.pack);
  const packed = decided
    .filter((c) => c.provenance!.pack.decision === "packed")
    .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);

  return {
    api_version: JALINGO_API_VERSION,
    index_version: corpus.indexVersion,
    query,
    budget_tokens: budget,
    tokens_used: packed.at(-1)?.provenance!.pack.runningTotal ?? 0,
    keyword: keyword.map(([chunk_id, bm25], i) => ({ chunk_id, rank: i + 1, bm25 })),
    vector: vector.map(([chunk_id, cosine], i) => ({ chunk_id, rank: i + 1, cosine })),
    fused: fused.map((chunk_id) => ({
      chunk_id,
      rrf: rrf.get(chunk_id)!,
      link_boost: boost.get(chunk_id)!,
      final: final.get(chunk_id)!,
    })),
    packed: packed.map((c) => ({
      chunk_id: c.id,
      tokens: c.provenance!.pack.tokens,
      running_total: c.provenance!.pack.runningTotal!,
    })),
    dropped: decided
      .filter((c) => c.provenance!.pack.decision === "dropped")
      .map((c) => ({ chunk_id: c.id, reason: c.provenance!.pack.reason ?? "other" })),
    chunks: Object.fromEntries(
      fused.map((id) => {
        const c = byId.get(id)!;
        return [
          id,
          {
            text: c.text,
            path: c.path,
            heading_path: c.headingPath,
            tags: c.tags,
            hash: c.hash,
            tokens: c.tokens,
          },
        ];
      }),
    ),
  };
}
