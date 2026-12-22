import { describe, expect, it } from "vitest";
import {
  AdapterError,
  AppError,
  ERROR_CODES,
  EmbeddingError,
  GenerationError,
  ValidationError,
  httpStatusFor,
} from "../src/errors";

describe("TC-FND-005 AppError subclasses carry code, httpStatus and hint", () => {
  const cause = new Error("root cause");

  it.each([
    [new AdapterError("ADAPTER_CONNECT_FAILED", "down", { adapterKind: "chroma", cause }), 502],
    [new AdapterError("RETRIEVAL_FAILED", "failed", { adapterKind: "in-memory", cause }), 502],
    [new EmbeddingError("EMBEDDING_FAILED", "bad", { cause }), 502],
    [new EmbeddingError("EMBEDDING_DIMENSION_MISMATCH", "dims", { cause }), 422],
    [new GenerationError("GENERATION_FAILED", "no", { cause }), 502],
    [new GenerationError("UPSTREAM_TIMEOUT", "slow", { cause }), 504],
    [new GenerationError("RATE_LIMITED", "429", { cause }), 429],
    [new ValidationError("invalid", { cause }), 400],
  ])("%s → HTTP %i", (error, status) => {
    expect(error).toBeInstanceOf(AppError);
    expect(error).toBeInstanceOf(Error);
    expect(ERROR_CODES).toContain(error.code);
    expect(error.httpStatus).toBe(status);
    expect(httpStatusFor(error.code)).toBe(status);
    expect(error.cause).toBe(cause);
  });

  it("keeps adapter kind, hint and details", () => {
    const error = new AdapterError("ADAPTER_CONNECT_FAILED", "Chroma unreachable", {
      adapterKind: "chroma",
      hint: "Is Chroma running on localhost:8000?",
      details: { url: "http://localhost:8000" },
    });
    expect(error.adapterKind).toBe("chroma");
    expect(error.hint).toMatch(/Chroma running/);
    expect(error.details).toEqual({ url: "http://localhost:8000" });
    expect(error.name).toBe("AdapterError");
  });

  it("maps every documented code to a status", () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        "VALIDATION_ERROR",
        "ADAPTER_NOT_FOUND",
        "ADAPTER_CONNECT_FAILED",
        "RETRIEVAL_FAILED",
        "EMBEDDING_FAILED",
        "EMBEDDING_DIMENSION_MISMATCH",
        "PROMPT_BUILD_FAILED",
        "GENERATION_FAILED",
        "UPSTREAM_TIMEOUT",
        "RATE_LIMITED",
        "INTERNAL_ERROR",
      ]),
    );
    for (const code of ERROR_CODES) expect(httpStatusFor(code)).toBeGreaterThanOrEqual(400);
  });
});

describe("TC-RMT-059 a refused Origin has its own code", () => {
  it("ORIGIN_NOT_ALLOWED is a 403", () => {
    expect(ERROR_CODES).toContain("ORIGIN_NOT_ALLOWED");
    expect(httpStatusFor("ORIGIN_NOT_ALLOWED" as (typeof ERROR_CODES)[number])).toBe(403);
  });
});
