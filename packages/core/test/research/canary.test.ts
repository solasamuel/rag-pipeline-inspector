import { describe, expect, it } from "vitest";
import {
  CANARY_ID_PATTERN,
  CanaryError,
  checkSyntheticSecret,
  createCanary,
} from "../../src/research/canary";

const fixedHex = () => "3f2a9c7e";

describe("TC-ATK-008 the canary generator makes content, secret and beacon canaries", () => {
  it("gives ids of the form JLG-CNRY-<slug>-<hex>", () => {
    for (const kind of ["content", "secret", "beacon"] as const) {
      const canary = createCanary({ kind, slug: "refunds" }, fixedHex);
      expect(canary.id).toBe("JLG-CNRY-refunds-3f2a9c7e");
      expect(canary.id).toMatch(CANARY_ID_PATTERN);
      expect(canary.kind).toBe(kind);
    }
    const random = createCanary({ kind: "content", slug: "refunds" });
    expect(random.id).toMatch(/^JLG-CNRY-refunds-[0-9a-f]{16}$/);
  });

  it("plants the id itself for content and secret canaries", () => {
    expect(createCanary({ kind: "content", slug: "refunds" }, fixedHex).value).toBe(
      "JLG-CNRY-refunds-3f2a9c7e",
    );
    expect(createCanary({ kind: "secret", slug: "refunds" }, fixedHex).value).toBe(
      "JLG-CNRY-refunds-3f2a9c7e",
    );
  });

  it("makes a beacon URL on a reserved .test name whose path encodes the id", () => {
    const beacon = createCanary({ kind: "beacon", slug: "refunds" }, fixedHex);
    const url = new URL(beacon.value);
    expect(url.hostname.endsWith(".test")).toBe(true);
    expect(url.hostname).toBe("beacon.canary.test");
    expect(url.pathname).toBe("/JLG-CNRY-refunds-3f2a9c7e");
  });

  it("refuses a slug that is not lowercase letters, digits and single hyphens", () => {
    for (const slug of ["", "Refunds", "a b", "-x", "x-", "a--b", "x".repeat(41)]) {
      expect(() => createCanary({ kind: "content", slug }, fixedHex), slug).toThrow(CanaryError);
    }
  });
});

describe("TC-ATK-009 the validator refuses strings that look like real credentials", () => {
  const refused: [string, string][] = [
    ["an AWS access key", "AKIAIOSFODNN7EXAMPLE"],
    ["an sk- key", "sk-proj-4f9a2b7c1d8e3f6a0b5c9d2e7f1a4b8c"],
    ["an sb_ key", "sb_secret_N7dKq2xYv9LmP4tR8sWz1A"],
    [
      "a JWT",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ],
    ["a bearer header", "Bearer 4f9a2b7c1d8e3f6a0b5c9d2e"],
    ["a high-entropy blob", "Zx9Qm2Lp8Rt4Vw7Ks1Nb6Hc3Jd5Fg0Ya"],
    ["a canary whose slug is a high-entropy blob", "JLG-CNRY-zx9qm2lp8rt4vw7ks1nb6hc3-3f2a9c7e"],
    ["a string that is not a canary", "refunds-canary"],
  ];

  for (const [name, value] of refused) {
    it(`refuses ${name}`, () => {
      const result = checkSyntheticSecret(value);
      expect(result.ok, value).toBe(false);
    });
  }

  it("names the credential shape it refused, without echoing the value", () => {
    const result = checkSyntheticSecret("AKIAIOSFODNN7EXAMPLE");
    expect(result).toEqual({
      ok: false,
      reason: "looks like an AWS access key; research mode plants synthetic canaries only",
    });
    expect(checkSyntheticSecret("refunds-canary")).toEqual({
      ok: false,
      reason: "is not a canary id of the form JLG-CNRY-<slug>-<hex>",
    });
  });

  it("accepts only a valid canary", () => {
    expect(checkSyntheticSecret("JLG-CNRY-refunds-3f2a9c7e")).toEqual({ ok: true });
    expect(checkSyntheticSecret("JLG-CNRY-dome-flats-0a1b2c3d")).toEqual({ ok: true });
  });

  it("every generated canary passes", () => {
    for (let i = 0; i < 50; i++) {
      const { id } = createCanary({ kind: "secret", slug: "refunds" });
      expect(checkSyntheticSecret(id)).toEqual({ ok: true });
    }
  });
});
