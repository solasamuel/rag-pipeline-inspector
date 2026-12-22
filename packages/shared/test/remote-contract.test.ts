import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import {
  AdapterCapabilitiesSchema,
  AdapterConfigSchema,
  InspectionPayloadSchema,
  LIMITS,
  QueryRequestSchema,
  SearchOptionsSchema,
  normaliseScore,
  queryEmbeddingOf,
  resolveQueryRequest,
  selectionOf,
} from "../src";
import type { AdapterCapabilities, DistanceMetric, ScoreMetric } from "../src";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../fixtures/payloads/${name}`, import.meta.url), "utf8"));

const vectorStore = { nativeMetric: "cosine_similarity", supportsRejected: true, maxTopK: 50 };
const remote = {
  nativeMetric: "rank_fusion",
  supportsRejected: true,
  maxTopK: 50,
  queryEmbedding: "remote",
  selection: "budget",
  budget: { unit: "tokens", default: 600, min: 100, max: 4000 },
  stages: [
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
  ],
};

describe("TC-RMT-001 schemas accept the remote-pipeline kind and the new optional capability fields", () => {
  it("parses an adapter config of kind remote-pipeline", () => {
    const config = {
      id: "jalingo",
      kind: "remote-pipeline",
      options: { url: "https://envy.example-tailnet.ts.net", profile: "jalingo-v1" },
    };
    expect(AdapterConfigSchema.parse(config)).toEqual(config);
  });

  it("parses capabilities with and without the new members", () => {
    expect(AdapterCapabilitiesSchema.parse(remote)).toEqual(remote);
    expect(AdapterCapabilitiesSchema.parse(vectorStore)).toEqual(vectorStore);
    expectTypeOf<z.infer<typeof AdapterCapabilitiesSchema>>().toEqualTypeOf<AdapterCapabilities>();
  });

  it("reads an absent selection as threshold and an absent queryEmbedding as inspector", () => {
    const plain = AdapterCapabilitiesSchema.parse(vectorStore);
    expect(selectionOf(plain)).toBe("threshold");
    expect(queryEmbeddingOf(plain)).toBe("inspector");
    const budget = AdapterCapabilitiesSchema.parse(remote);
    expect(selectionOf(budget)).toBe("budget");
    expect(queryEmbeddingOf(budget)).toBe("remote");
    expect(selectionOf(undefined)).toBe("threshold");
  });

  it("rejects a budget range that is not ordered, and an unknown stage metric", () => {
    expect(
      AdapterCapabilitiesSchema.safeParse({
        ...remote,
        budget: { unit: "tokens", default: 50, min: 100, max: 4000 },
      }).success,
    ).toBe(false);
    expect(
      AdapterCapabilitiesSchema.safeParse({
        ...remote,
        stages: [{ ...remote.stages[0], metric: "tf-idf" }],
      }).success,
    ).toBe(false);
  });
});

describe("TC-RMT-002 existing contracts are unchanged by the extensions", () => {
  it("a release 0.1.0 payload still parses, and the parsed value equals the file", () => {
    const file = fixture("release-0.1.0-sample.json");
    expect(InspectionPayloadSchema.parse(file)).toEqual(file);
  });

  it("normaliseScore throws for rank_fusion; DistanceMetric does not include it", () => {
    const fused: ScoreMetric = "rank_fusion";
    expect(() => normaliseScore(0.03, fused as unknown as DistanceMetric)).toThrow(
      /Unknown distance metric "rank_fusion"/,
    );
    expectTypeOf<"rank_fusion">().not.toMatchTypeOf<DistanceMetric>();
  });

  it("search options without a budget are as before", () => {
    const options = { topK: 5, threshold: 0.7, includeRejected: true };
    expect(SearchOptionsSchema.parse(options)).toEqual(options);
  });
});

describe("TC-RMT-003 budgetTokens is validated on the request", () => {
  const base = { query: "q", adapterId: "jalingo" };

  it.each([0, 1.5, 40_000, -600])("rejects budgetTokens %s naming the field", (budgetTokens) => {
    const result = QueryRequestSchema.safeParse({ ...base, budgetTokens });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join("."))).toEqual(["budgetTokens"]);
  });

  it("accepts 1 and the documented maximum of 32 000", () => {
    expect(LIMITS.budgetTokensMax).toBe(32_000);
    for (const budgetTokens of [1, 600, 32_000]) {
      expect(QueryRequestSchema.safeParse({ ...base, budgetTokens }).success).toBe(true);
    }
  });

  it("resolveQueryRequest carries a budget only when the request names one", () => {
    const defaults = { model: "claude-sonnet-5-5", maxTokens: 1024 };
    expect(resolveQueryRequest({ ...base, budgetTokens: 900 }, defaults).budgetTokens).toBe(900);
    expect(resolveQueryRequest(base, defaults)).not.toHaveProperty("budgetTokens");
  });
});
