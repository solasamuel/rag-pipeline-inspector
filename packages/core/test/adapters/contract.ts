import type { RetrievedChunk } from "@rpi/shared";
import { beforeAll, describe, expect, it } from "vitest";
import type { VectorStoreAdapter } from "../../src";

/**
 * TS-ADAPTER-CONTRACT: invariants every VectorStoreAdapter must satisfy (ARCHITECTURE §6.1).
 * `setup` must return a connected adapter seeded with TD-METRIC-SET.
 */
export function describeAdapterContract(name: string, setup: () => Promise<VectorStoreAdapter>) {
  describe(`adapter contract: ${name}`, () => {
    let adapter: VectorStoreAdapter;
    const search = (topK: number, threshold: number, includeRejected = true) =>
      adapter.search("reference query", { topK, threshold, includeRejected });

    beforeAll(async () => {
      adapter = await setup();
    });

    it("TC-RMT-002 a threshold-selecting adapter declares none of the pipeline capabilities", () => {
      const capabilities = adapter.capabilities();
      if (capabilities.selection === "budget") return;
      for (const key of Object.keys(capabilities)) {
        expect(["nativeMetric", "supportsRejected", "maxTopK", "embeddingDimensions"]).toContain(
          key,
        );
      }
    });

    it("TC-ADP-001 sorts by score descending with 1-based ranks", async () => {
      const results = await search(5, 0.5);
      expect(results.length).toBeGreaterThan(1);
      results.forEach((chunk, i) => {
        expect(chunk.rank).toBe(i + 1);
        if (i > 0) expect(chunk.score).toBeLessThanOrEqual(results[i - 1]!.score);
      });
    });

    it("TC-ADP-002 returns finite scores in [0, 1] with raw score and metric", async () => {
      for (const chunk of await search(5, 0.5)) {
        expect(Number.isFinite(chunk.score)).toBe(true);
        expect(chunk.score).toBeGreaterThanOrEqual(0);
        expect(chunk.score).toBeLessThanOrEqual(1);
        expect(Number.isFinite(chunk.rawScore)).toBe(true);
        expect(chunk.rawMetric).toBe(adapter.capabilities().nativeMetric);
      }
    });

    it("TC-ADP-003 flags rejected === score < threshold and caps accepted at topK", async () => {
      const results = await search(2, 0.5);
      for (const chunk of results) expect(chunk.rejected).toBe(chunk.score < 0.5);
      expect(results.filter((c) => !c.rejected).length).toBeLessThanOrEqual(2);

      const pivot = results.find((c) => c.score > 0 && c.score < 1) as RetrievedChunk;
      const atThreshold = await search(5, pivot.score);
      expect(atThreshold.find((c) => c.id === pivot.id)?.rejected).toBe(false);
    });

    it("TC-ADP-004 omits rejected chunks when includeRejected is false; ids are unique", async () => {
      const results = await search(5, 0.5, false);
      expect(results.every((c) => !c.rejected)).toBe(true);
      const all = await search(5, 0);
      expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    });
  });
}
