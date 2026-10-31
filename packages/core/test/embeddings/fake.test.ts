import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider, cosineSimilarity } from "../../src";

describe("TC-FND-008 FakeEmbeddingProvider is deterministic and semantically ordered", () => {
  const provider = new FakeEmbeddingProvider(256);

  it("produces identical unit vectors for identical text", async () => {
    const [a] = await provider.embed(["refund policy"], "document");
    const [b] = await new FakeEmbeddingProvider(256).embed(["refund policy"], "query");
    expect(a).toEqual(b);
    expect(a).toHaveLength(256);
    expect(Math.hypot(...a!)).toBeCloseTo(1, 10);
  });

  it("scores related text above unrelated text", async () => {
    const [refund, details, quantum] = await provider.embed(
      ["refund policy", "refund policy details", "quantum chromodynamics"],
      "document",
    );
    expect(cosineSimilarity(refund!, details!)).toBeGreaterThan(
      cosineSimilarity(refund!, quantum!),
    );
    expect(cosineSimilarity(refund!, details!)).toBeGreaterThan(0.7);
  });

  it("returns a unit vector for text without tokens", async () => {
    const [v] = await provider.embed(["  ...  "], "query");
    expect(Math.hypot(...v!)).toBeCloseTo(1, 10);
  });

  it("is identified as fake:<dims>", () => {
    expect(provider.id).toBe("fake:256");
    expect(provider.dimensions).toBe(256);
  });
});

describe("FakeEmbeddingProvider score calibration (sample data at the default 0.7 threshold)", () => {
  const provider = new FakeEmbeddingProvider(256);
  const cos = async (x: string, y: string) => {
    const [a, b] = await provider.embed([x, y], "document");
    return cosineSimilarity(a!, b!);
  };

  it("maps unrelated text to ≈0.5 via a constant bias component", async () => {
    expect(await cos("refund window", "quantum chromodynamics")).toBeCloseTo(0.5, 6);
  });

  it("ignores stopwords and a plural 's'", async () => {
    expect(await cos("refund", "what are the refunds")).toBeCloseTo(1, 6);
  });
});
