import { describe, expect, it } from "vitest";
import { createScrubber, redactOptions, secretsOf } from "../src/redact";

describe("TC-RMT-019 an option that names an environment variable is not a secret (TK-13.04.03)", () => {
  const options = {
    url: "https://envy.example-tailnet.ts.net",
    tokenEnv: "JALINGO_INSPECT_TOKEN",
    nested: { apiKeyEnv: "SOME_SERVICE_API_KEY" },
    supabaseKey: "sb_secret_0123456789abcdef",
  };

  it("redactOptions leaves the variable's name in full and still masks real secrets", () => {
    expect(redactOptions(options)).toEqual({
      url: "https://envy.example-tailnet.ts.net",
      tokenEnv: "JALINGO_INSPECT_TOKEN",
      nested: { apiKeyEnv: "SOME_SERVICE_API_KEY" },
      supabaseKey: "sb_…cdef",
    });
  });

  it("secretsOf does not collect the name, so it is never scrubbed from output", () => {
    const secrets = secretsOf({ adapters: [{ options }] });
    expect(secrets).toEqual(["sb_secret_0123456789abcdef"]);
    const scrub = createScrubber(secrets);
    expect(scrub("Set JALINGO_INSPECT_TOKEN in the environment")).toBe(
      "Set JALINGO_INSPECT_TOKEN in the environment",
    );
  });

  it("only a key that ends in Env is a name: 'environmentToken' is still a secret", () => {
    expect(redactOptions({ environmentToken: "abcdefghijklmnop" })).toEqual({
      environmentToken: "abc…mnop",
    });
  });
});
