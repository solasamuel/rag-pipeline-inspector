import { describe, expect, it } from "vitest";
import { contextUsage, contextWindowFor, estimateTokens } from "../src/tokens";

describe("TC-PRM-009 token estimate (≈4 chars per token)", () => {
  it.each([
    ["", 0],
    ["abc", 1],
    ["abcd", 1],
    ["abcde", 2],
    ["x".repeat(400), 100],
  ])("%j → %i", (text, tokens) => {
    expect(estimateTokens(text)).toBe(tokens);
  });
});

describe("TC-PRM-009 breakdown total and multi-byte text", () => {
  it("totals system + chunks + query", async () => {
    const { buildPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE } = await import("../src/prompt-builder");
    const prompt = buildPrompt({
      template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunks: [
        {
          id: "a",
          text: "Refunds within 30 days.",
          source: "a.md",
          score: 0.9,
          rawScore: 0.9,
          rawMetric: "cosine_similarity",
          rank: 1,
          metadata: {},
          rejected: false,
        },
      ],
      query: "How long?",
    });
    const { system, chunks, query } = prompt.tokenBreakdown;
    expect(prompt.tokenEstimate).toBe(system + chunks + query);
    expect(query).toBe(estimateTokens("How long?"));
  });

  it("counts UTF-16 code units, so emoji and accents never undercount to 0", () => {
    expect(estimateTokens("é")).toBe(1);
    expect(estimateTokens("😀😀")).toBe(1);
    expect(estimateTokens("日本語の文章")).toBe(2);
  });
});

describe("TC-PRM-010 context window lookup and usage", () => {
  it("knows current Claude models and falls back conservatively", () => {
    expect(contextWindowFor("claude-sonnet-5-5")).toBe(1_000_000);
    expect(contextWindowFor("claude-opus-5-5")).toBe(1_000_000);
    expect(contextWindowFor("claude-haiku-4-5")).toBe(200_000);
    expect(contextWindowFor("some-future-model")).toBe(200_000);
  });

  it("warns above 80% of the window", () => {
    expect(contextUsage(170_000, "claude-haiku-4-5")).toEqual({
      window: 200_000,
      fraction: 0.85,
      warn: true,
    });
    expect(contextUsage(160_000, "claude-haiku-4-5").warn).toBe(false);
  });
});
