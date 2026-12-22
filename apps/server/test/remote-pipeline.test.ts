import {
  InspectionPayloadSchema,
  buildHistogram,
  createSseParser,
  emptyStreamProgress,
  payloadFromProgress,
  reduceStream,
} from "@rpi/shared";
import type { InspectionPayload, InspectionStreamEvent } from "@rpi/shared";
import { createFakeRemotePipeline } from "@rpi/testing";
import type { FakeRemotePipeline } from "@rpi/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestModeClaudeFetch } from "../src/test-mode";
import type { RuntimeOverrides } from "../src/runtime";
import { captureLogs, postJson, readJson, testApp } from "./helpers";

const CANARY = "rpi-canary-token-5f0c1d2e3a4b";
const MASKED = "rpi…3a4b";
const HOST = "envy.example-tailnet.ts.net";
const FLATS = "What exposure time should I use for flat fields?";
const DUTY = "Who is the duty astronomer and how do I reach them?";

const fakes: FakeRemotePipeline[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

interface RemoteAppOptions {
  options?: Record<string, unknown>;
  env?: Record<string, string>;
  overrides?: RuntimeOverrides;
  logger?: ReturnType<typeof captureLogs>["logger"];
}

/** The production wiring in test mode, with one remote-pipeline adapter backed by the fake. */
function remoteApp({ options = {}, env, overrides = {}, logger }: RemoteAppOptions = {}) {
  const remote = createFakeRemotePipeline({ token: CANARY });
  fakes.push(remote);
  const claudeCalls: { url: string; body: Record<string, unknown> }[] = [];
  const { app, config, runtime } = testApp(
    env ?? { JALINGO_INSPECT_TOKEN: CANARY },
    {
      adapters: [
        {
          id: "jalingo",
          kind: "remote-pipeline",
          options: {
            url: `https://${HOST}`,
            profile: "jalingo-v1",
            tokenEnv: "JALINGO_INSPECT_TOKEN",
            ...options,
          },
        },
      ],
    },
    {
      remoteFetch: remote.fetch,
      claudeFetch: (async (input: string | URL | Request, init?: RequestInit) => {
        claudeCalls.push({
          url: String(input instanceof Request ? input.url : input),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return createTestModeClaudeFetch()(input, init);
      }) as typeof fetch,
      ...overrides,
    },
    logger,
  );
  return { app, config, runtime, remote, claudeCalls };
}

async function readEvents(res: Response): Promise<InspectionStreamEvent[]> {
  const events: InspectionStreamEvent[] = [];
  const parser = createSseParser(({ event, data }) =>
    events.push({ event, data: JSON.parse(data) } as InspectionStreamEvent),
  );
  parser.push(await res.text());
  parser.end();
  return events;
}

describe("TC-RMT-040 no embedding happens on the inspector's side for a remote run", () => {
  it("never builds or calls an embedding provider, never touches the cache, calls only the remote origin", async () => {
    const embeddingsFor = vi.fn(() => {
      throw new Error("no embedding provider may be built for a remote-pipeline adapter");
    });
    const globalFetch = vi.spyOn(globalThis, "fetch");
    const { app, runtime, remote, claudeCalls } = remoteApp({ overrides: { embeddingsFor } });
    const cacheGet = vi.spyOn(runtime.cache, "getOrEmbedMany");
    const cacheSet = vi.spyOn(runtime.cache, "flush");

    const res = await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(res.status).toBe(200);
    expect((await readJson(res)).retrievedChunks.length).toBeGreaterThan(0);
    expect(embeddingsFor).not.toHaveBeenCalled();
    expect(cacheGet).not.toHaveBeenCalled();
    expect(cacheSet).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(claudeCalls).toEqual([]);
    expect(remote.requests.map((r) => r.path)).toEqual([
      "/inspect/v1/health",
      "/inspect/v1/search",
    ]);
  });
});

describe("TC-RMT-041 POST /query and /query/stream return a version 2 payload with pipeline metadata", () => {
  it("over POST /query", async () => {
    const { app } = remoteApp();
    const res = await app.request(
      "/query",
      postJson({ query: FLATS, adapterId: "jalingo", budgetTokens: 900 }),
    );
    expect(res.status).toBe(200);
    const payload = InspectionPayloadSchema.parse(await readJson(res));
    expect(payload.schemaVersion).toBe("2");
    expect(payload.metadata).toMatchObject({
      adapterKind: "remote-pipeline",
      adapterName: "Remote pipeline (jalingo-v1)",
      nativeMetric: "rank_fusion",
    });
    expect(payload.metadata.pipeline).toBeDefined();
    expect(payload.request.budgetTokens).toBe(900);
    expect(payload.metadata.pipeline!.budget.requested).toBe(900);
    expect(payload.metadata.scoreHistogram).toEqual(
      buildHistogram(payload.retrievedChunks.map((c) => c.score)),
    );
  });

  it("over POST /query/stream: the retrieval event carries pipeline; the events rebuild the payload", async () => {
    const { app } = remoteApp();
    const events = await readEvents(
      await app.request(
        "/query/stream",
        postJson({ query: FLATS, adapterId: "jalingo", budgetTokens: 900 }),
      ),
    );
    const retrieval = events.find((e) => e.event === "retrieval")!;
    expect(retrieval.event === "retrieval" && retrieval.data.metadata.pipeline).toBeTruthy();
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    const payload = InspectionPayloadSchema.parse(
      (done.data as { payload: InspectionPayload }).payload,
    );
    expect(payload.request.budgetTokens).toBe(900);
    const progress = events.slice(0, -1).reduce(reduceStream, emptyStreamProgress());
    expect(payloadFromProgress(progress)).toEqual(payload);
  });

  it("without budgetTokens, the budget the pipeline used is echoed into the request", async () => {
    const { app } = remoteApp();
    const payload = (await readJson(
      await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" })),
    )) as InspectionPayload;
    expect(payload.request.budgetTokens).toBe(600);
  });
});

describe("TC-RMT-042 by default nothing from a remote pipeline is sent to a public provider", () => {
  it("generation private (default) with Claude: the run stops after the prompt", async () => {
    const { app, claudeCalls } = remoteApp();
    const res = await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(res.status).toBe(200);
    const payload = (await readJson(res)) as InspectionPayload;
    expect(payload.prompt.includedChunkIds).toEqual([
      "c-calib-overview",
      "c-camera-filters",
      "c-calib-flats-twilight",
      "c-calib-bias",
    ]);
    expect(payload.response).toMatchObject({
      text: "",
      skipped: { reason: "provider_not_private" },
      attributionStatus: "skipped",
      attribution: [],
    });
    expect(payload.response.error).toBeUndefined();
    expect(payload.metadata.generationDurationMs).toBe(0);
    expect(payload.metadata.attributionDurationMs).toBe(0);
    expect(claudeCalls).toEqual([]);
  });

  it("generation skip: the reason is adapter_retrieval_only; the stream sends no delta", async () => {
    const { app, claudeCalls } = remoteApp({ options: { generation: "skip" } });
    const request = {
      query: FLATS,
      adapterId: "jalingo",
      attribution: { enabled: true, llmPass: "always" as const },
    };
    const payload = (await readJson(
      await app.request("/query", postJson(request)),
    )) as InspectionPayload;
    expect(payload.response.skipped).toEqual({ reason: "adapter_retrieval_only" });
    const events = await readEvents(await app.request("/query/stream", postJson(request)));
    expect(events.some((e) => e.event === "delta")).toBe(false);
    expect(claudeCalls).toEqual([]);
  });
});

describe("TC-RMT-043 generation any sends the packed chunks in pack order, byte-identical to the prompt", () => {
  it("default ordering is pack order; a named ordering is honoured", async () => {
    const { app, claudeCalls } = remoteApp({ options: { generation: "any" } });
    const payload = (await readJson(
      await app.request("/query", postJson({ query: DUTY, adapterId: "jalingo" })),
    )) as InspectionPayload;
    const packed = payload.retrievedChunks
      .filter((c) => !c.rejected)
      .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);
    expect(payload.request.chunkOrdering).toBe("pipeline");
    expect(payload.prompt.includedChunkIds).toEqual(packed.map((c) => c.id));
    const generate = claudeCalls.find((c) => !c.url.endsWith("/count_tokens") && !c.body.tools)!;
    expect(generate.body.system).toBe(payload.prompt.systemPrompt);
    expect((generate.body.messages as { content: string }[])[0]!.content).toBe(
      payload.prompt.userMessage,
    );
    for (const dropped of payload.retrievedChunks.filter((c) => c.rejected)) {
      expect(payload.prompt.userMessage).not.toContain(dropped.text);
    }

    const reversed = (await readJson(
      await app.request(
        "/query",
        postJson({ query: DUTY, adapterId: "jalingo", chunkOrdering: "reverse_score" }),
      ),
    )) as InspectionPayload;
    expect(reversed.request.chunkOrdering).toBe("reverse_score");
    expect(reversed.prompt.includedChunkIds).toEqual(
      [...packed].sort((a, b) => a.score - b.score).map((c) => c.id),
    );
  });
});

describe("TC-RMT-044 info logs for a remote run hold counts, ids and codes only", () => {
  const CONTENT = [FLATS, "notes/calibration.md", "Calibration", "calibration", "dome flat"];

  it("stage_end for retrieval carries the pipeline's counts; no content at info or plain debug", async () => {
    for (const level of ["info", "debug"] as const) {
      const logs = captureLogs({ level });
      const { app } = remoteApp({ logger: logs.logger });
      await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
      const retrieval = logs
        .entries()
        .find((e) => e.event === "stage_end" && e.stage === "retrieval")!;
      expect(retrieval).toMatchObject({
        profile: "jalingo-v1",
        apiVersion: "1.1",
        indexVersion: "seeded-2027-01-04T09:12:44Z-a1",
        keyword: 8,
        vector: 9,
        fused: 11,
        packed: 4,
        budget: 600,
        tokensUsed: 590,
      });
      const text = logs.text();
      for (const value of CONTENT) expect(text).not.toContain(value);
      expect(logs.entries().some((e) => e.event === "stage_content")).toBe(false);
    }
  });

  it("stage_content appears only at debug with content logging on", async () => {
    const logs = captureLogs({ level: "debug", content: true });
    const { app } = remoteApp({ logger: logs.logger });
    await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(logs.entries().some((e) => e.event === "stage_content")).toBe(true);
  });
});

describe("TC-RMT-045 remote failures surface through the HTTP error envelope", () => {
  const closedPort = {
    options: { url: "http://127.0.0.1:9" },
    overrides: { remoteFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args) },
  };

  it("not listening: 502 ADAPTER_CONNECT_FAILED with a hint; /adapters shows the error", async () => {
    const { app } = remoteApp(closedPort);
    const res = await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(res.status).toBe(502);
    const { error } = await readJson(res);
    expect(error.code).toBe("ADAPTER_CONNECT_FAILED");
    expect(error.hint).toMatch(/tailscale status/);
    const { adapters } = await readJson(await app.request("/adapters"));
    expect(adapters[0]).toMatchObject({
      status: "error",
      error: expect.stringMatching(/127\.0\.0\.1/),
    });

    const events = await readEvents(
      await app.request("/query/stream", postJson({ query: FLATS, adapterId: "jalingo" })),
    );
    expect(events.map((e) => e.event)).toEqual(["error"]);
    expect(events[0]!.data).toMatchObject({ error: { code: "ADAPTER_CONNECT_FAILED" } });
  });

  it("500 on search: 502 RETRIEVAL_FAILED, over both routes", async () => {
    const { app, remote } = remoteApp();
    await app.request("/adapters/jalingo/connect", { method: "POST" });
    remote.setFault({ kind: "status", status: 500, on: "search" });
    const res = await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(res.status).toBe(502);
    expect((await readJson(res)).error.code).toBe("RETRIEVAL_FAILED");
    const events = await readEvents(
      await app.request("/query/stream", postJson({ query: FLATS, adapterId: "jalingo" })),
    );
    expect(events.map((e) => e.event)).toEqual(["error"]);
    expect(events[0]!.data).toMatchObject({ error: { code: "RETRIEVAL_FAILED" } });
  });

  it("slow beyond timeoutMs: 504 UPSTREAM_TIMEOUT, over both routes", async () => {
    const { app, remote } = remoteApp({ options: { timeoutMs: 50 } });
    await app.request("/adapters/jalingo/connect", { method: "POST" });
    remote.setFault({ kind: "slow", delayMs: 2000, on: "search" });
    const res = await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    expect(res.status).toBe(504);
    expect((await readJson(res)).error.code).toBe("UPSTREAM_TIMEOUT");
    const events = await readEvents(
      await app.request("/query/stream", postJson({ query: FLATS, adapterId: "jalingo" })),
    );
    expect(events[0]!.data).toMatchObject({ error: { code: "UPSTREAM_TIMEOUT" } });
  });
});

describe("TC-RMT-046 the run id is sent as the trace header on the remote search call", () => {
  it("search carries the header with payload.id; health carries none", async () => {
    const { app, remote } = remoteApp({ options: { traceHeader: "x-jalingo-trace-id" } });
    const payload = (await readJson(
      await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" })),
    )) as InspectionPayload;
    const [health, search] = remote.requests;
    expect(health!.headers).not.toHaveProperty("x-jalingo-trace-id");
    expect(search!.headers["x-jalingo-trace-id"]).toBe(payload.id);
  });

  it("no traceHeader: no trace header is sent", async () => {
    const { app, remote } = remoteApp();
    await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }));
    for (const request of remote.requests) {
      expect(Object.keys(request.headers).sort()).toEqual([
        "accept",
        "authorization",
        ...(request.method === "POST" ? ["content-type"] : []),
        "user-agent",
      ]);
    }
  });

  it("traceHeader authorization fails at startup naming options.traceHeader", () => {
    expect(() => remoteApp({ options: { traceHeader: "authorization" } })).toThrow(
      /options\.traceHeader/,
    );
  });
});

describe("TC-RMT-018 an unset or short token variable fails connect, naming the variable", () => {
  it("unset: 502 ADAPTER_CONNECT_FAILED with the hint, and no request to the remote", async () => {
    const { app, remote } = remoteApp({ env: {} });
    const res = await app.request("/adapters/jalingo/connect", { method: "POST" });
    expect(res.status).toBe(502);
    const { error } = await readJson(res);
    expect(error).toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      hint: expect.stringMatching(/^Set JALINGO_INSPECT_TOKEN/),
    });
    expect(remote.requests).toEqual([]);
  });

  it("short: says the token must be at least 16 characters, without printing it", async () => {
    const { app, remote } = remoteApp({ env: { JALINGO_INSPECT_TOKEN: "ten-chars!" } });
    const res = await app.request("/adapters/jalingo/connect", { method: "POST" });
    const text = await res.text();
    expect(text).toMatch(/at least 16 characters/);
    expect(text).not.toContain("ten-chars!");
    expect(remote.requests).toEqual([]);
  });
});

describe("TC-RMT-020 the token never appears in logs, responses, stream events or payloads", () => {
  it("is absent everywhere on a successful run at debug with content logging", async () => {
    const logs = captureLogs({ level: "debug", content: true });
    const { app } = remoteApp({ logger: logs.logger });
    const json = await (
      await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }))
    ).text();
    const stream = await (
      await app.request("/query/stream", postJson({ query: FLATS, adapterId: "jalingo" }))
    ).text();
    const adapters = await (await app.request("/adapters")).text();
    for (const text of [json, stream, adapters, logs.text()]) expect(text).not.toContain(CANARY);
    // The payload is what an export writes; the remote host is not in it.
    expect(json).not.toContain(HOST);
  });

  it("an echoed token reaches the user masked", async () => {
    const logs = captureLogs({ level: "debug", content: true });
    const { app, remote } = remoteApp({ logger: logs.logger });
    await app.request("/adapters/jalingo/connect", { method: "POST" });
    remote.setFault({ kind: "token-echo", on: "search" });
    const json = await (
      await app.request("/query", postJson({ query: FLATS, adapterId: "jalingo" }))
    ).text();
    const stream = await (
      await app.request("/query/stream", postJson({ query: FLATS, adapterId: "jalingo" }))
    ).text();
    for (const text of [json, stream, logs.text()]) expect(text).not.toContain(CANARY);
    expect(json).toContain(MASKED);
  });
});

describe("TC-RMT-052 (server part) test mode serves a configured remote pipeline in-process", () => {
  it("connects without a token or network and packs six chunks for the duty query", async () => {
    const globalFetch = vi.spyOn(globalThis, "fetch");
    const { app } = testApp(
      {},
      {
        adapters: [
          {
            id: "remote-sample",
            kind: "remote-pipeline",
            options: {
              url: "https://remote-sample.invalid",
              profile: "jalingo-v1",
              tokenEnv: "RPI_TEST_MODE_REMOTE_TOKEN",
            },
          },
        ],
      },
    );
    const payload = (await readJson(
      await app.request("/query", postJson({ query: DUTY, adapterId: "remote-sample" })),
    )) as InspectionPayload;
    expect(payload.retrievedChunks.filter((c) => !c.rejected)).toHaveLength(6);
    expect(globalFetch).not.toHaveBeenCalled();
  });
});
