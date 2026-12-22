import { readFileSync } from "node:fs";
// A relative import: @rpi/testing depends on this package, so it cannot be a dependency of it.
import { makePipelinePayload } from "../../testing/src/pipeline-payload";
import { describe, expect, it } from "vitest";
import {
  InspectionPayloadSchema,
  SCHEMA_VERSION,
  emptyStreamProgress,
  orderChunks,
  payloadFromProgress,
  reduceStream,
} from "../src";
import type { InspectionPayload, InspectionStreamEvent } from "../src";

const release010 = (): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      new URL("../../../fixtures/payloads/release-0.1.0-sample.json", import.meta.url),
      "utf8",
    ),
  );

const clone = <T>(value: T): T => structuredClone(value);
const pathsOf = (value: unknown) => {
  const result = InspectionPayloadSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => i.path.join("."));
};

describe("TC-RMT-004 the version 2 schema accepts pipeline payloads and rejects inconsistent ones", () => {
  it("parses a pipeline payload unchanged", () => {
    const payload = makePipelinePayload();
    expect(InspectionPayloadSchema.parse(payload)).toEqual(payload);
    expect(payload.retrievedChunks.map((c) => c.id)).toEqual(["c1", "c4", "c2", "c3"]);
  });

  it.each<[string, (p: InspectionPayload) => void, string]>([
    [
      "rejected flipped on a packed chunk (3′)",
      (p) => void (p.retrievedChunks[0]!.rejected = true),
      "retrievedChunks.0.rejected",
    ],
    [
      "provenance removed from one chunk (8)",
      (p) => void delete p.retrievedChunks[1]!.provenance,
      "retrievedChunks.1.provenance",
    ],
    [
      "a packed chunk's tokens changed so the total no longer matches (4′)",
      (p) => void (p.retrievedChunks[1]!.provenance!.pack.tokens = 400),
      "retrievedChunks.1.provenance.pack.tokens",
    ],
    [
      "fusion.final different from rawScore (8)",
      (p) => void (p.retrievedChunks[2]!.provenance!.fusion.final += 0.001),
      "retrievedChunks.2.provenance.fusion.final",
    ],
    [
      "fusion.rank different from rank (8)",
      (p) => void (p.retrievedChunks[2]!.provenance!.fusion.rank = 1),
      "retrievedChunks.2.provenance.fusion.rank",
    ],
    [
      "two packed chunks with the same order (8)",
      (p) => void (p.retrievedChunks[3]!.provenance!.pack.order = 1),
      "retrievedChunks.3.provenance.pack.order",
    ],
    [
      "a running total that goes down along the pack order (8)",
      (p) => void (p.retrievedChunks[3]!.provenance!.pack.runningTotal = 100),
      "retrievedChunks.3.provenance.pack.runningTotal",
    ],
    [
      "a chunk with no stage hit",
      (p) => void (p.retrievedChunks[0]!.provenance!.hits = []),
      "retrievedChunks.0.provenance.hits",
    ],
    [
      "tokens used that is not the packed total (4′)",
      (p) => void (p.metadata.pipeline!.budget.used = 561),
      "metadata.pipeline.budget.used",
    ],
  ])("rejects %s, naming the chunk and field", (_label, tamper, path) => {
    const payload = clone(makePipelinePayload());
    tamper(payload);
    expect(pathsOf(payload)).toContain(path);
  });

  it("accepts running totals and a used figure that include a declared per-chunk overhead", () => {
    const payload = clone(makePipelinePayload());
    payload.metadata.pipeline!.pack.overheadTokens = 10;
    payload.metadata.pipeline!.budget.used = 610;
    for (const { provenance } of payload.retrievedChunks) {
      if (provenance!.pack.order) provenance!.pack.runningTotal! += 10 * provenance!.pack.order;
    }
    expect(pathsOf(payload)).toEqual([]);
  });

  it("requires rank_fusion chunks and metadata to agree", () => {
    const payload = clone(makePipelinePayload());
    payload.retrievedChunks[0]!.rawMetric = "cosine_similarity";
    expect(pathsOf(payload)).toContain("retrievedChunks.0.rawMetric");
  });

  it("the payload carries no URL or host name of the remote side", () => {
    expect(JSON.stringify(makePipelinePayload())).not.toMatch(/https?:\/\/|ts\.net/);
  });
});

describe("TC-RMT-005 version 1 payloads parse unchanged; pipeline data requires version 2", () => {
  it("a release 0.1.0 payload parses and equals its input", () => {
    const file = release010();
    expect(file.schemaVersion).toBe("1");
    expect(InspectionPayloadSchema.parse(file)).toEqual(file);
  });

  it.each<[string, (p: InspectionPayload) => void, string]>([
    [
      "metadata.pipeline",
      (p) => void (p.metadata.pipeline = makePipelinePayload().metadata.pipeline!),
      "metadata.pipeline",
    ],
    [
      "chunk provenance",
      (p) =>
        void (p.retrievedChunks[0]!.provenance =
          makePipelinePayload().retrievedChunks[0]!.provenance!),
      "retrievedChunks.0.provenance",
    ],
    ["request.budgetTokens", (p) => void (p.request.budgetTokens = 600), "request.budgetTokens"],
    [
      "response.skipped",
      (p) => void (p.response.skipped = { reason: "adapter_retrieval_only" }),
      "response.skipped",
    ],
    [
      "a rank_fusion metric",
      (p) => void (p.metadata.nativeMetric = "rank_fusion"),
      "metadata.nativeMetric",
    ],
  ])("rejects %s in a file marked version 1", (_label, add, path) => {
    const payload = release010() as unknown as InspectionPayload;
    add(payload);
    const result = InspectionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    const issue = result.error!.issues.find((i) => i.path.join(".") === path);
    expect(issue?.message).toMatch(/requires schemaVersion "2"/);
  });

  it("accepts a version 2 payload with no pipeline data: an ordinary vector-store run", () => {
    const payload = { ...release010(), schemaVersion: "2" };
    expect(InspectionPayloadSchema.parse(payload)).toEqual(payload);
  });

  it("rejects any other version", () => {
    for (const schemaVersion of ["0", "3", 2, undefined]) {
      expect(pathsOf({ ...release010(), schemaVersion })).toEqual(["schemaVersion"]);
    }
  });

  it("writes one version, and it is 2", () => {
    expect(SCHEMA_VERSION).toBe("2");
  });
});

describe("TC-RMT-006 stream events assemble to the done payload for a pipeline run", () => {
  const done = makePipelinePayload();
  const { response, metadata } = done;
  const events: InspectionStreamEvent[] = [
    {
      event: "retrieval",
      data: {
        id: done.id,
        createdAt: done.createdAt,
        query: done.query,
        request: done.request,
        retrievedChunks: done.retrievedChunks,
        metadata: {
          adapterName: metadata.adapterName,
          adapterKind: metadata.adapterKind,
          nativeMetric: metadata.nativeMetric,
          searchDurationMs: metadata.searchDurationMs,
          scoreHistogram: metadata.scoreHistogram,
          pipeline: metadata.pipeline!,
        },
        warnings: [],
      },
    },
    { event: "prompt", data: { prompt: done.prompt, warnings: [] } },
    {
      event: "generation_done",
      data: {
        response: {
          text: response.text,
          model: response.model,
          inputTokens: 0,
          outputTokens: 0,
          stopReason: null,
          skipped: response.skipped!,
        },
        generationDurationMs: 0,
        warnings: [],
      },
    },
    {
      event: "attribution",
      data: {
        attribution: [],
        attributionStatus: "skipped",
        attributionDurationMs: 0,
        warnings: [],
      },
    },
  ];

  it("the provisional payload after retrieval and prompt already has provenance and pipeline info", () => {
    const progress = events.slice(0, 2).reduce(reduceStream, emptyStreamProgress());
    const provisional = payloadFromProgress(progress)!;
    expect(provisional.schemaVersion).toBe("2");
    expect(provisional.metadata.pipeline).toEqual(metadata.pipeline);
    expect(provisional.retrievedChunks.every((c) => c.provenance)).toBe(true);
  });

  it("the assembled payload deep-equals the done payload", () => {
    const progress = events.reduce(reduceStream, emptyStreamProgress());
    expect(payloadFromProgress(progress)).toEqual(done);
    expect(InspectionPayloadSchema.parse(payloadFromProgress(progress))).toEqual(done);
  });

  it("a vector-store run assembles to version 2 without pipeline members", () => {
    const { pipeline: _pipeline, ...plain } = (events[0] as { data: { metadata: object } }).data
      .metadata as Record<string, unknown>;
    const retrieval = {
      event: "retrieval",
      data: { ...(events[0]!.data as object), metadata: plain },
    } as InspectionStreamEvent;
    const assembled = payloadFromProgress(
      [retrieval, events[1]!].reduce(reduceStream, emptyStreamProgress()),
    )!;
    expect(assembled.schemaVersion).toBe("2");
    expect(assembled.metadata).not.toHaveProperty("pipeline");
  });
});

describe("pipeline ordering injects chunks in pack order", () => {
  it("orders packed chunks by their position in the packed context", () => {
    const packed = makePipelinePayload().retrievedChunks.filter((c) => !c.rejected);
    expect(orderChunks(packed, "pipeline").map((c) => c.id)).toEqual(["c1", "c4", "c3"]);
    expect(orderChunks([...packed].reverse(), "pipeline").map((c) => c.id)).toEqual([
      "c1",
      "c4",
      "c3",
    ]);
  });

  it("falls back to score order for chunks without provenance", () => {
    const plain = makePipelinePayload()
      .retrievedChunks.map(({ provenance: _provenance, ...chunk }) => chunk)
      .reverse();
    expect(orderChunks(plain, "pipeline").map((c) => c.id)).toEqual(["c1", "c4", "c2", "c3"]);
  });
});
