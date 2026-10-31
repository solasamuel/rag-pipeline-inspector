import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type {
  AttributionSchema,
  InspectionPayloadSchema,
  PromptSectionSchema,
  SearchOptionsSchema,
} from "../src/schemas";
import { QueryRequestSchema, RetrievedChunkSchema } from "../src/schemas";
import type {
  Attribution,
  InspectionPayload,
  PromptSection,
  QueryRequest,
  RetrievedChunk,
  SearchOptions,
} from "../src/types";

const chunk: RetrievedChunk = {
  id: "c1",
  text: "Refunds are available within 30 days.",
  score: 0.8,
  rawScore: 0.8,
  rawMetric: "cosine_similarity",
  rank: 1,
  source: "refunds.md",
  metadata: {},
  rejected: false,
};

describe("TC-FND-003 schemas and types are equivalent", () => {
  it("z.infer of each schema equals the shared TypeScript type", () => {
    expectTypeOf<z.infer<typeof RetrievedChunkSchema>>().toEqualTypeOf<RetrievedChunk>();
    expectTypeOf<z.infer<typeof SearchOptionsSchema>>().toEqualTypeOf<SearchOptions>();
    expectTypeOf<z.infer<typeof QueryRequestSchema>>().toEqualTypeOf<QueryRequest>();
    expectTypeOf<z.infer<typeof PromptSectionSchema>>().toEqualTypeOf<PromptSection>();
    expectTypeOf<z.infer<typeof AttributionSchema>>().toEqualTypeOf<Attribution>();
    expectTypeOf<z.infer<typeof InspectionPayloadSchema>>().toEqualTypeOf<InspectionPayload>();
  });
});

describe("TC-FND-004 schemas enforce documented ranges", () => {
  const base = { query: "q", adapterId: "sample" };

  it.each([
    ["topK 0", { topK: 0 }, "topK"],
    ["topK 51", { topK: 51 }, "topK"],
    ["threshold -0.1", { threshold: -0.1 }, "threshold"],
    ["threshold 1.1", { threshold: 1.1 }, "threshold"],
    ["empty query", { query: "" }, "query"],
    ["4001-char query", { query: "x".repeat(4001) }, "query"],
    ["20001-char template", { systemPromptTemplate: "x".repeat(20001) }, "systemPromptTemplate"],
  ])("rejects %s with a path-specific issue", (_label, patch, path) => {
    const result = QueryRequestSchema.safeParse({ ...base, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join("."))).toContain(path);
  });

  it.each([
    { topK: 1 },
    { topK: 50 },
    { threshold: 0 },
    { threshold: 1 },
    { query: "x".repeat(4000) },
  ])("accepts boundary value %o", (patch) => {
    expect(QueryRequestSchema.safeParse({ ...base, ...patch }).success).toBe(true);
  });

  it.each([1.2, Number.NaN, -0.01])("rejects RetrievedChunk score %s", (score) => {
    const result = RetrievedChunkSchema.safeParse({ ...chunk, score });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["score"]);
  });

  it("accepts a valid chunk", () => {
    expect(RetrievedChunkSchema.parse(chunk)).toEqual(chunk);
  });
});
