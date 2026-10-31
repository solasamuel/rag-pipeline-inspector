import { describe, expect, it } from "vitest";
import { DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "../src/prompt-builder";
import { QUERY_DEFAULTS, resolveQueryRequest } from "../src/request";

describe("TC-API-005 defaults are applied (resolveQueryRequest)", () => {
  it("fills every optional field", () => {
    expect(
      resolveQueryRequest(
        { query: "q", adapterId: "sample" },
        { model: "claude-sonnet-5-5", maxTokens: 1024 },
      ),
    ).toEqual({
      adapterId: "sample",
      topK: 5,
      threshold: 0.7,
      systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      model: "claude-sonnet-5-5",
      maxTokens: 1024,
      chunkOrdering: "score",
      attribution: { enabled: true, llmPass: "auto" },
    });
  });

  it("keeps explicit values, including threshold 0", () => {
    const resolved = resolveQueryRequest(
      { query: "q", adapterId: "a", threshold: 0, topK: 2, model: "m", chunkOrdering: "document" },
      { model: "default", maxTokens: 1024 },
    );
    expect(resolved).toMatchObject({
      threshold: 0,
      topK: 2,
      model: "m",
      chunkOrdering: "document",
    });
    expect(QUERY_DEFAULTS.threshold).toBe(0.7);
  });
});
