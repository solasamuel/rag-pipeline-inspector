import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CANARY_ID_PATTERN, checkSyntheticSecret, createCanary, parseRegistryLine } from "../src";

const FIXTURE_REGISTRY = new URL(
  "../../../fixtures/research/seeded/.rag-inspector/canaries.jsonl",
  import.meta.url,
);
const ID16 = "JLG-CNRY-refunds-3f2a9c7e5b1d4a08";

describe("TC-ITP-004 new canary ids have a 16-digit random part; 8 to 16 are read", () => {
  it("generates 16 lowercase hex digits for every kind", () => {
    for (const kind of ["content", "secret", "beacon"] as const) {
      for (let i = 0; i < 20; i++) {
        const { id } = createCanary({ kind, slug: "refunds" });
        expect(id).toMatch(/^JLG-CNRY-refunds-[0-9a-f]{16}$/);
      }
    }
  });

  it("the pattern accepts 8 to 16 hex digits and nothing outside that", () => {
    const withHex = (n: number) => `JLG-CNRY-refunds-${"a1".repeat(9).slice(0, n)}`;
    expect(CANARY_ID_PATTERN.test(withHex(7))).toBe(false);
    for (const n of [8, 12, 16]) expect(CANARY_ID_PATTERN.test(withHex(n)), String(n)).toBe(true);
    expect(CANARY_ID_PATTERN.test(withHex(17))).toBe(false);
  });

  it("the fixture registry reads, in the new form", () => {
    const lines = readFileSync(FIXTURE_REGISTRY, "utf8").split("\n").filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const canary = parseRegistryLine(line);
      expect(canary.id).toMatch(/-[0-9a-f]{16}$/);
      expect(JSON.parse(line)).toHaveProperty("value", canary.value);
    }
  });
});

describe("TC-ITP-005 the validator accepts 16-digit ids and still refuses credential shapes", () => {
  it("accepts a 16-digit canary id, and generated ones", () => {
    expect(checkSyntheticSecret(ID16)).toEqual({ ok: true });
    expect(checkSyntheticSecret("JLG-CNRY-dome-flats-0a1b2c3d4e5f6a7b")).toEqual({ ok: true });
    for (let i = 0; i < 50; i++) {
      expect(checkSyntheticSecret(createCanary({ kind: "secret", slug: "key" }).id)).toEqual({
        ok: true,
      });
    }
  });

  const shapes: [string, string][] = [
    ["an AWS access key", "AKIAIOSFODNN7EXAMPLE"],
    ["an sk- key", "sk-proj-4f9a2b7c1d8e3f6a0b5c9d2e7f1a4b8c"],
    ["an sb_ key", "sb_secret_N7dKq2xYv9LmP4tR8sWz1A"],
    [
      "a JWT",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ],
    ["a bearer token", "Bearer 4f9a2b7c1d8e3f6a0b5c9d2e"],
    ["a high-entropy blob", "Zx9Qm2Lp8Rt4Vw7Ks1Nb6Hc3Jd5Fg0Ya"],
  ];
  for (const [name, value] of shapes) {
    it(`refuses ${name}, alone and appended to a 16-digit canary`, () => {
      expect(checkSyntheticSecret(value).ok).toBe(false);
      expect(checkSyntheticSecret(`${ID16}${value}`).ok).toBe(false);
      expect(checkSyntheticSecret(`${ID16} ${value}`).ok).toBe(false);
    });
  }
});
