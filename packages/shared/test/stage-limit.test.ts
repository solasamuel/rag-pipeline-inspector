import { describe, expect, it } from "vitest";
import {
  AdapterCapabilitiesSchema,
  RetrievalPipelineInfoSchema,
  StageDescriptorSchema,
} from "../src";

const keyword = {
  id: "keyword",
  kind: "keyword",
  label: "Keyword (FTS5 BM25)",
  metric: "bm25",
  better: "lower",
  limit: 20,
} as const;
const vector = (limit: number) => ({
  id: "vector",
  kind: "vector",
  label: "Vector (cosine)",
  metric: "cosine_similarity",
  better: "higher",
  limit,
});

const capabilities = (limit: number) => ({
  nativeMetric: "rank_fusion",
  supportsRejected: true,
  maxTopK: 50,
  queryEmbedding: "remote",
  selection: "budget",
  budget: { unit: "tokens", default: 600, min: 100, max: 4000 },
  stages: [keyword, vector(limit)],
});

const pipelineInfo = (limit: number) => ({
  profile: "jalingo-v1",
  apiVersion: "1.1",
  indexVersion: "2027-01-04T09:12:44Z-3f2a",
  queryEmbedding: "remote",
  stages: [
    { ...keyword, returned: 6 },
    { ...vector(limit), returned: 0 },
  ],
  fusion: { method: "rrf", k: 60, boosts: ["link"] },
  selection: "budget",
  budget: { unit: "tokens", requested: 600, used: 561, min: 100, max: 4000 },
  pack: { strategy: "greedy_skip", overheadTokens: 0 },
  repack: "exact",
  score: { kind: "rank_fusion", normalisation: "min_max", min: 0.01, max: 0.02 },
});

describe("TC-RMT-062 a stage with limit 0 is declared but not in use", () => {
  it("parses limit 0 in the stage, capability and pipeline info schemas", () => {
    expect(StageDescriptorSchema.safeParse(vector(0)).success).toBe(true);
    expect(AdapterCapabilitiesSchema.safeParse(capabilities(0)).success).toBe(true);
    expect(RetrievalPipelineInfoSchema.safeParse(pipelineInfo(0)).success).toBe(true);
  });

  it.each([-1, 1.5])("rejects limit %d", (limit) => {
    expect(StageDescriptorSchema.safeParse(vector(limit)).success).toBe(false);
    expect(AdapterCapabilitiesSchema.safeParse(capabilities(limit)).success).toBe(false);
    expect(RetrievalPipelineInfoSchema.safeParse(pipelineInfo(limit)).success).toBe(false);
  });
});
