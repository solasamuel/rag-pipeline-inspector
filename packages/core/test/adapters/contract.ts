import { AdapterError, ERROR_CODES } from "@rpi/shared";
import type { RetrievalPipelineInfo, RetrievedChunk } from "@rpi/shared";
import { beforeAll, describe, expect, it } from "vitest";
import type { VectorStoreAdapter } from "../../src";

export interface AdapterContractOptions {
  /** The query the suite searches with. Default "reference query" (TD-METRIC-SET). */
  query?: string;
  /** Budget selection: a query whose result drops a chunk for a reason other than the budget. */
  duplicateQuery?: string;
  /** Ways to make search() fail; each must reject with an AdapterError (invariant 7). */
  failures?: Record<string, () => Promise<unknown>>;
}

interface ContractSearch {
  topK: number;
  threshold: number;
  includeRejected?: boolean;
  budgetTokens?: number;
  query?: string;
}

/**
 * TS-ADAPTER-CONTRACT: invariants every VectorStoreAdapter must satisfy (ARCHITECTURE §6.1,
 * §18.5). `setup` must return a connected adapter: seeded with TD-METRIC-SET for a vector store,
 * or backed by the fake remote pipeline for a budget-selecting adapter. The suite reads
 * capabilities().selection: invariants 1, 2, 5, 6 and 7 run for every adapter; 3 and 4 only for
 * threshold selection; 3′, 4′ and 8 only for budget selection. A case that does not apply is
 * reported as skipped.
 */
export function describeAdapterContract(
  name: string,
  setup: () => Promise<VectorStoreAdapter>,
  options: AdapterContractOptions = {},
) {
  describe(`adapter contract: ${name}`, () => {
    let adapter: VectorStoreAdapter;
    const query = options.query ?? "reference query";
    const isBudget = () => adapter.capabilities().selection === "budget";

    const run = async (request: ContractSearch) => {
      let pipeline: RetrievalPipelineInfo | undefined;
      const chunks = await adapter.search(
        request.query ?? query,
        {
          topK: request.topK,
          threshold: request.threshold,
          includeRejected: request.includeRejected ?? true,
          ...(request.budgetTokens !== undefined ? { budgetTokens: request.budgetTokens } : {}),
        },
        {
          warn: () => {},
          reportPipeline: (info) => {
            pipeline = info;
          },
        },
      );
      return { chunks, pipeline };
    };
    const search = async (topK: number, threshold: number, includeRejected = true) =>
      (await run({ topK, threshold, includeRejected })).chunks;

    beforeAll(async () => {
      adapter = await setup();
    });

    it("TC-RMT-002 a threshold-selecting adapter declares none of the pipeline capabilities", (ctx) => {
      const capabilities = adapter.capabilities();
      if (capabilities.selection === "budget") ctx.skip();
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

    it("TC-ADP-003 flags rejected === score < threshold and caps accepted at topK", async (ctx) => {
      if (isBudget()) ctx.skip();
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

    it("TC-RMT-054 3′: rejected iff dropped by the packer, independent of threshold and topK", async (ctx) => {
      if (!isBudget()) ctx.skip();
      const budgetTokens = adapter.capabilities().budget!.default;
      const at0 = await run({ topK: 5, threshold: 0, budgetTokens });
      const at1 = await run({ topK: 5, threshold: 1, budgetTokens });
      const top1 = await run({ topK: 1, threshold: 0, budgetTokens });
      for (const chunk of at0.chunks) {
        expect(chunk.rejected).toBe(chunk.provenance!.pack.decision === "dropped");
      }
      expect(at1.chunks).toEqual(at0.chunks);
      expect(top1.chunks).toEqual(at0.chunks);

      if (options.duplicateQuery) {
        const { chunks } = await run({ topK: 5, threshold: 0, query: options.duplicateQuery });
        const lowestAccepted = Math.min(...chunks.filter((c) => !c.rejected).map((c) => c.score));
        const highestRejected = Math.max(...chunks.filter((c) => c.rejected).map((c) => c.score));
        expect(lowestAccepted).toBeLessThan(highestRejected);
      }
    });

    it("TC-RMT-055 4′ and 8: accepted tokens within the budget; provenance is consistent", async (ctx) => {
      if (!isBudget()) ctx.skip();
      const { min, max } = adapter.capabilities().budget!;
      const budgets = [300, 600, 1200].filter((b) => b >= min && b <= max);
      for (const budgetTokens of budgets) {
        const { chunks, pipeline } = await run({ topK: 5, threshold: 0.5, budgetTokens });
        const accepted = chunks.filter((c) => !c.rejected);
        const overhead = pipeline!.pack.overheadTokens;
        const spent = accepted.reduce((sum, c) => sum + c.provenance!.pack.tokens + overhead, 0);
        expect(spent).toBeLessThanOrEqual(budgetTokens);
        expect(spent).toBe(pipeline!.budget.used);

        for (const chunk of chunks) {
          expect(chunk.provenance).toBeDefined();
          expect(chunk.provenance!.fusion.final).toBe(chunk.rawScore);
          expect(chunk.provenance!.fusion.rank).toBe(chunk.rank);
        }
        const packed = accepted.map((c) => c.provenance!.pack).sort((a, b) => a.order! - b.order!);
        expect(packed.map((p) => p.order)).toEqual(packed.map((_, i) => i + 1));
        packed.forEach((p, i) => {
          if (i > 0) expect(p.runningTotal!).toBeGreaterThanOrEqual(packed[i - 1]!.runningTotal!);
        });
      }

      const wide = await run({ topK: 5, threshold: 0.5, budgetTokens: max });
      const third = wide.chunks
        .filter((c) => !c.rejected)
        .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!)[2];
      if (third && third.provenance!.pack.runningTotal! >= min) {
        const exact = await run({
          topK: 5,
          threshold: 0.5,
          budgetTokens: third.provenance!.pack.runningTotal!,
        });
        expect(exact.chunks.find((c) => c.id === third.id)!.rejected).toBe(false);
      }
    });

    it("TC-RMT-056 7: only AdapterError escapes the adapter", async (ctx) => {
      if (!options.failures) ctx.skip();
      for (const [label, fail] of Object.entries(options.failures!)) {
        const error = await fail().then(
          () => new Error(`${label} did not fail`),
          (e: unknown) => e,
        );
        expect(error, label).toBeInstanceOf(AdapterError);
        expect(ERROR_CODES, label).toContain((error as AdapterError).code);
        expect((error as AdapterError).adapterKind, label).toBe(adapter.kind);
      }
    });
  });
}
