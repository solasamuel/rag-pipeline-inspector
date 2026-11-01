import { describe, expect, it } from "vitest";
import { detectDrift } from "../src/drift";
import { DEFAULT_SYSTEM_PROMPT_TEMPLATE } from "../src/prompt-builder";
import type { ResolvedQueryRequest } from "../src/types";

const executed: ResolvedQueryRequest = {
  adapterId: "sample",
  topK: 5,
  threshold: 0.7,
  systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  model: "claude-sonnet-5-5",
  maxTokens: 1024,
  chunkOrdering: "score",
  attribution: { enabled: true, llmPass: "auto" },
};
const client = {
  threshold: 0.7,
  systemPromptTemplate: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  chunkOrdering: "score" as const,
};

describe("TC-PRM-017 drift selector detects each drift source", () => {
  it("reports no drift for identical settings or a threshold within epsilon", () => {
    expect(detectDrift(executed, client)).toEqual({ drifted: false, reasons: [] });
    expect(detectDrift(executed, { ...client, threshold: 0.7000000001 })).toEqual({
      drifted: false,
      reasons: [],
    });
  });

  it.each([
    [{ threshold: 0.65 }, ["threshold"]],
    [{ systemPromptTemplate: "Answer tersely.\n{{chunks}}" }, ["template"]],
    [{ chunkOrdering: "reverse_score" as const }, ["ordering"]],
    [{ threshold: 0.5, chunkOrdering: "document" as const }, ["threshold", "ordering"]],
  ])("%j → %j", (change, reasons) => {
    expect(detectDrift(executed, { ...client, ...change })).toEqual({ drifted: true, reasons });
  });
});
