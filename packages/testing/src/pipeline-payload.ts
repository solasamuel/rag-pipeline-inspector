import { DEFAULT_SYSTEM_PROMPT_TEMPLATE, buildHistogram, buildPrompt } from "@rpi/shared";
import type {
  InspectionPayload,
  RetrievalPipelineInfo,
  RetrievedChunk,
  StageDescriptor,
} from "@rpi/shared";

export const PIPELINE_STAGES: StageDescriptor[] = [
  {
    id: "keyword",
    kind: "keyword",
    label: "Keyword (FTS5 BM25)",
    metric: "bm25",
    better: "lower",
    limit: 20,
  },
  {
    id: "vector",
    kind: "vector",
    label: "Vector (cosine)",
    metric: "cosine_similarity",
    better: "higher",
    limit: 20,
  },
];

interface Seed {
  id: string;
  text: string;
  path: string;
  tokens: number;
  keyword?: [rank: number, bm25: number];
  vector?: [rank: number, cosine: number];
  boost: number;
  pack: { order: number; runningTotal: number } | { reason: "budget" | "duplicate" };
}

/**
 * Four fused candidates at budget 600 under greedy_skip. In fused order: c1 and c4 are packed,
 * c2 does not fit (630 > 600) and is dropped, c3 is smaller and is packed after it — so the packed
 * chunks are not a prefix of the ranking.
 */
const SEEDS: Seed[] = [
  {
    id: "c1",
    text: "Dome flats: expose for 8 seconds in the R band with the flat-field lamps at setting 3.",
    path: "notes/flat-fields.md",
    tokens: 180,
    keyword: [1, -7.31],
    vector: [3, 0.71],
    boost: 0,
    pack: { order: 1, runningTotal: 180 },
  },
  {
    id: "c2",
    text: "Twilight flats need a clear western sky and exposures that track the fading light.",
    path: "notes/twilight-flats.md",
    tokens: 200,
    vector: [1, 0.78],
    boost: 0.002,
    pack: { reason: "budget" },
  },
  {
    id: "c3",
    text: "The flat-field lamp log is kept in the control room binder.",
    path: "notes/lamp-log.md",
    tokens: 150,
    keyword: [2, -5.02],
    boost: 0,
    pack: { order: 3, runningTotal: 580 },
  },
  {
    id: "c4",
    text: "Calibration frames are taken at the start of every night: bias, dark, then flats.",
    path: "notes/calibration.md",
    tokens: 250,
    keyword: [3, -4.4],
    vector: [2, 0.74],
    boost: 0,
    pack: { order: 2, runningTotal: 430 },
  },
];

const RRF_K = 60;

/** The candidates of a remote pipeline run, in fused rank order, with provenance. */
export function makePipelineChunks(): RetrievedChunk[] {
  const fused = SEEDS.map((seed) => {
    const base =
      (seed.keyword ? 1 / (RRF_K + seed.keyword[0]) : 0) +
      (seed.vector ? 1 / (RRF_K + seed.vector[0]) : 0);
    return { seed, base, final: base + seed.boost };
  }).sort((a, b) => b.final - a.final);
  const max = fused[0]!.final;
  const min = fused.at(-1)!.final;
  return fused.map(({ seed, base, final }, i) => ({
    id: seed.id,
    text: seed.text,
    score: (final - min) / (max - min),
    rawScore: final,
    rawMetric: "rank_fusion",
    rank: i + 1,
    source: seed.path,
    metadata: {
      path: seed.path,
      headingPath: ["Calibration"],
      tags: ["calibration"],
      hash: `h-${seed.id}`,
      tokens: seed.tokens,
    },
    rejected: !("order" in seed.pack),
    provenance: {
      hits: [
        ...(seed.keyword
          ? [{ stage: "keyword", rank: seed.keyword[0], rawScore: seed.keyword[1] }]
          : []),
        ...(seed.vector
          ? [{ stage: "vector", rank: seed.vector[0], rawScore: seed.vector[1] }]
          : []),
      ],
      fusion: {
        method: "rrf",
        base,
        boosts: [{ name: "link", value: seed.boost }],
        final,
        rank: i + 1,
      },
      pack:
        "order" in seed.pack
          ? { decision: "packed", tokens: seed.tokens, ...seed.pack }
          : {
              decision: "dropped",
              tokens: seed.tokens,
              reason: seed.pack.reason,
              remoteReason: seed.pack.reason,
            },
    },
  }));
}

export function makePipelineInfo(chunks: RetrievedChunk[]): RetrievalPipelineInfo {
  const finals = chunks.map((c) => c.rawScore);
  const returned = (stage: string) =>
    chunks.filter((c) => c.provenance!.hits.some((h) => h.stage === stage)).length;
  return {
    profile: "jalingo-v1",
    apiVersion: "1.1",
    indexVersion: "2027-01-04T09:12:44Z-3f2a",
    queryEmbedding: "remote",
    embeddingModel: "example-embedding-model",
    stages: PIPELINE_STAGES.map((stage) => ({ ...stage, returned: returned(stage.id) })),
    fusion: { method: "rrf", k: RRF_K, boosts: ["link"] },
    selection: "budget",
    budget: { unit: "tokens", requested: 600, used: 580, min: 100, max: 4000 },
    pack: { strategy: "greedy_skip", overheadTokens: 0 },
    repack: "exact",
    score: {
      kind: "rank_fusion",
      normalisation: "min_max",
      min: Math.min(...finals),
      max: Math.max(...finals),
    },
  };
}

/** A schema version 2 payload as a remote pipeline run with skipped generation produces it. */
export function makePipelinePayload(overrides: Partial<InspectionPayload> = {}): InspectionPayload {
  const retrievedChunks = makePipelineChunks();
  const query = "What exposure time should I use for flat fields?";
  const packed = retrievedChunks
    .filter((c) => !c.rejected)
    .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);
  const { warnings, ...prompt } = buildPrompt({
    template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
    chunks: packed,
    query,
  });
  return {
    schemaVersion: "2",
    id: "remote-run-1",
    createdAt: "2027-01-04T10:00:00.000Z",
    query,
    request: {
      adapterId: "jalingo",
      topK: 5,
      threshold: 0.7,
      systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      model: "claude-sonnet-5-5",
      maxTokens: 1024,
      chunkOrdering: "pipeline",
      attribution: { enabled: true, llmPass: "auto" },
      budgetTokens: 600,
    },
    retrievedChunks,
    prompt,
    response: {
      text: "",
      model: "claude-sonnet-5-5",
      inputTokens: 0,
      outputTokens: 0,
      stopReason: null,
      attribution: [],
      attributionStatus: "skipped",
      skipped: { reason: "provider_not_private" },
    },
    metadata: {
      adapterName: "Remote pipeline (jalingo-v1)",
      adapterKind: "remote-pipeline",
      nativeMetric: "rank_fusion",
      searchDurationMs: 412,
      generationDurationMs: 0,
      attributionDurationMs: 0,
      scoreHistogram: buildHistogram(retrievedChunks.map((c) => c.score)),
      warnings,
      pipeline: makePipelineInfo(retrievedChunks),
    },
    ...overrides,
  };
}
