import { describe, expect, it } from "vitest";
import { estimateTokens } from "../src/tokens";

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
