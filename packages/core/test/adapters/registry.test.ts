import type { AdapterConfig, RetrievedChunk } from "@rpi/shared";
import { describe, expect, it, vi } from "vitest";
import { AdapterRegistry } from "../../src";
import type { VectorStoreAdapter } from "../../src";

function stubAdapter(connect: () => Promise<void>): VectorStoreAdapter {
  return {
    name: "Stub",
    kind: "in-memory",
    connect,
    search: async (): Promise<RetrievedChunk[]> => [],
    capabilities: () => ({
      nativeMetric: "cosine_similarity",
      supportsRejected: true,
      maxTopK: 50,
    }),
  };
}

const configs: AdapterConfig[] = [
  { id: "a", kind: "in-memory", options: {} },
  { id: "c", kind: "chroma", options: {} },
];

describe("TC-ADP-005 registry connects lazily once and retries after failure", () => {
  it("connects once for concurrent callers", async () => {
    const connect = vi.fn(() => new Promise<void>((r) => setTimeout(r, 5)));
    const registry = new AdapterRegistry(configs, { "in-memory": () => stubAdapter(connect) });
    expect(registry.list().find((a) => a.id === "a")?.status).toBe("unconnected");
    const adapters = await Promise.all(Array.from({ length: 5 }, () => registry.get("a")));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(new Set(adapters).size).toBe(1);
    expect(registry.list().find((a) => a.id === "a")).toMatchObject({
      status: "connected",
      capabilities: { maxTopK: 50 },
    });
  });

  it("rethrows a failed connect and retries on the next call", async () => {
    const connect = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    const registry = new AdapterRegistry(configs, { "in-memory": () => stubAdapter(connect) });
    await expect(registry.get("a")).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/boom/),
    });
    expect(registry.list().find((a) => a.id === "a")).toMatchObject({
      status: "error",
      error: expect.stringMatching(/boom/),
    });
    await expect(registry.get("a")).resolves.toBeDefined();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("throws ADAPTER_NOT_FOUND listing available ids", async () => {
    const registry = new AdapterRegistry(configs, {});
    await expect(registry.get("nope")).rejects.toMatchObject({
      code: "ADAPTER_NOT_FOUND",
      message: expect.stringMatching(/a, c/),
    });
  });

  it("reports kinds that are not implemented yet as connect failures", async () => {
    const registry = new AdapterRegistry(configs, {});
    await expect(registry.get("c")).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/chroma.*not available/),
    });
  });
});

describe("TC-RMT-001 the registry lists the capabilities an adapter declares", () => {
  it("includes selection, queryEmbedding, budget and stages for the adapter that sets them only", async () => {
    const budget = { unit: "tokens" as const, default: 600, min: 100, max: 4000 };
    const remote: VectorStoreAdapter = {
      ...stubAdapter(async () => {}),
      name: "Remote pipeline (stub)",
      kind: "remote-pipeline",
      capabilities: () => ({
        nativeMetric: "rank_fusion",
        supportsRejected: true,
        maxTopK: 50,
        queryEmbedding: "remote",
        selection: "budget",
        budget,
        stages: [],
      }),
    };
    const registry = new AdapterRegistry(
      [...configs, { id: "r", kind: "remote-pipeline", options: {} }],
      { "in-memory": () => stubAdapter(async () => {}), "remote-pipeline": () => remote },
    );
    await registry.get("a");
    await registry.get("r");
    const [plain, , listed] = registry.list();
    expect(listed).toMatchObject({
      kind: "remote-pipeline",
      capabilities: { selection: "budget", queryEmbedding: "remote", budget, stages: [] },
    });
    expect(Object.keys(plain!.capabilities!)).toEqual([
      "nativeMetric",
      "supportsRejected",
      "maxTopK",
    ]);
  });
});
