import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InspectionPayloadSchema } from "../packages/shared/src";
import { describe, expect, it } from "vitest";
import { buildRemotePayloads, payloadPath, serialise } from "../scripts/build-remote-payloads";

const REPO = resolve(import.meta.dirname, "..");

describe("fixtures/payloads/remote-*.json are what the server sends today", () => {
  it("match a fresh run of the real adapter and pipeline over the seeded corpus, and validate", async () => {
    const payloads = await buildRemotePayloads();
    for (const [name, payload] of Object.entries(payloads)) {
      expect(
        readFileSync(join(REPO, payloadPath(name)), "utf8"),
        `${name}: run pnpm fixtures:payloads`,
      ).toBe(serialise(payload));
      expect(InspectionPayloadSchema.safeParse(payload).success, name).toBe(true);
    }
  });
});
