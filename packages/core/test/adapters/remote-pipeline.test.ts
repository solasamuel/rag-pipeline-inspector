import { AdapterError, ValidationError } from "@rpi/shared";
import type { AdapterConfig, RetrievalPipelineInfo, RetrievedChunk } from "@rpi/shared";
import { createFakeRemotePipeline } from "@rpi/testing";
import type { FakeRemotePipeline, RemoteFault } from "@rpi/testing";
import { afterEach, describe, expect, it } from "vitest";
import { REMOTE_PROFILES, RemotePipelineAdapter, getRemoteProfile } from "../../src/adapters";
import type { RemotePipelineAdapterDeps } from "../../src/adapters";
import { describeAdapterContract } from "./contract";

const TOKEN = "seeded-inspection-token-0123456789";
const URL_BASE = "https://envy.example-tailnet.ts.net";
const FLATS = "What exposure time should I use for flat fields?";
const WIND = "What is the dome's wind limit?";
const DUTY = "Who is the duty astronomer and how do I reach them?";
const DEWAR = "How do I fill the camera dewar with liquid nitrogen?";

const config = (options: Record<string, unknown> = {}): AdapterConfig => ({
  id: "jalingo",
  kind: "remote-pipeline",
  options: {
    url: URL_BASE,
    profile: "jalingo-v1",
    tokenEnv: "JALINGO_INSPECT_TOKEN",
    ...options,
  },
});

const fakes: FakeRemotePipeline[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

function setup(
  deps: Partial<RemotePipelineAdapterDeps> = {},
  fakeOptions: Partial<Parameters<typeof createFakeRemotePipeline>[0]> = {},
) {
  const remote = createFakeRemotePipeline({ token: TOKEN, ...fakeOptions });
  fakes.push(remote);
  const adapter = new RemotePipelineAdapter({ token: TOKEN, fetch: remote.fetch, ...deps });
  return { remote, adapter };
}

/** Wraps the fake so a test can rewrite a search response. */
function rewriting(remote: FakeRemotePipeline, rewrite: (body: Record<string, unknown>) => void) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await remote.fetch(input, init);
    if (!String(input instanceof Request ? input.url : input).endsWith("/search")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    rewrite(body);
    return new Response(JSON.stringify(body), {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

interface Run {
  chunks: RetrievedChunk[];
  warnings: string[];
  pipeline: RetrievalPipelineInfo | undefined;
}

async function search(
  adapter: RemotePipelineAdapter,
  query: string,
  options: { budgetTokens?: number; includeRejected?: boolean; threshold?: number } = {},
): Promise<Run> {
  const warnings: string[] = [];
  let pipeline: RetrievalPipelineInfo | undefined;
  const chunks = await adapter.search(
    query,
    {
      topK: 5,
      threshold: options.threshold ?? 0.7,
      includeRejected: options.includeRejected ?? true,
      ...(options.budgetTokens !== undefined ? { budgetTokens: options.budgetTokens } : {}),
    },
    {
      warn: (message) => warnings.push(message),
      reportPipeline: (info) => {
        pipeline = info;
      },
    },
  );
  return { chunks, warnings, pipeline };
}

const byId = (chunks: RetrievedChunk[], id: string) => chunks.find((c) => c.id === id)!;
const expectAdapterError = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AdapterError);
  expect(error).toMatchObject({ code, adapterKind: "remote-pipeline" });
  return error as AdapterError;
};

describe("TC-RMT-031 connect() checks health and derives capabilities", () => {
  it("derives capabilities from the health document", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    expect(adapter.capabilities()).toEqual({
      nativeMetric: "rank_fusion",
      supportsRejected: true,
      maxTopK: 50,
      queryEmbedding: "remote",
      selection: "budget",
      budget: { unit: "tokens", default: 600, min: 100, max: 4000 },
      stages: [
        {
          id: "keyword",
          kind: "keyword",
          label: "Keyword (FTS5 BM25)",
          metric: "bm25",
          better: "lower",
          limit: 20,
        },
        {
          id: "vector",
          kind: "vector",
          label: "Vector (cosine)",
          metric: "cosine_similarity",
          better: "higher",
          limit: 20,
        },
      ],
    });
    expect(adapter.name).toBe("Remote pipeline (jalingo-v1)");
    expect(remote.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /inspect/v1/health"]);
  });

  it("a second connect makes one more health request and leaves state consistent", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    const before = adapter.capabilities();
    await adapter.connect(config());
    expect(remote.requests).toHaveLength(2);
    expect(adapter.capabilities()).toEqual(before);
    expect((await search(adapter, FLATS)).chunks.length).toBeGreaterThan(0);
  });

  it("an unknown profile fails with ADAPTER_CONNECT_FAILED listing jalingo-v1", async () => {
    const { remote, adapter } = setup();
    const error = await expectAdapterError(
      adapter.connect(config({ profile: "unknown" })),
      "ADAPTER_CONNECT_FAILED",
    );
    expect(error.message).toMatch(/"unknown".*jalingo-v1/);
    expect(remote.requests).toHaveLength(0);
  });

  it("the profile registry has jalingo-v1 with constant paths", () => {
    expect(Object.keys(REMOTE_PROFILES)).toEqual(["jalingo-v1"]);
    expect(getRemoteProfile("jalingo-v1")).toMatchObject({
      id: "jalingo-v1",
      apiMajor: "1",
      paths: { health: "/inspect/v1/health", search: "/inspect/v1/search" },
    });
  });

  it("fails without a token, or with one shorter than 16 characters, naming the variable", async () => {
    for (const token of [undefined, "short-token"]) {
      const { remote, adapter } = setup({ token });
      const error = await expectAdapterError(adapter.connect(config()), "ADAPTER_CONNECT_FAILED");
      expect(error.hint).toMatch(/Set JALINGO_INSPECT_TOKEN in the environment that starts/);
      expect(remote.requests).toHaveLength(0);
    }
  });

  it("search before connect fails as an AdapterError", async () => {
    const { adapter } = setup();
    await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
  });
});

describe("TC-RMT-032 API version pin", () => {
  it("connect fails naming both versions when the major differs", async () => {
    const { remote, adapter } = setup();
    remote.setFault({ kind: "api-version", version: "2.0" });
    const error = await expectAdapterError(adapter.connect(config()), "ADAPTER_CONNECT_FAILED");
    expect(error.message).toMatch(/2\.0/);
    expect(error.message).toMatch(/major 1\b/);
  });

  it("a newer minor with unknown fields is accepted; unknown fields are ignored", async () => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const response = await remote.fetch(input, init);
        const body = (await response.json()) as Record<string, unknown>;
        return Response.json({
          ...body,
          api_version: "1.4",
          future_member: { anything: [1, 2] },
        });
      }) as typeof fetch,
    });
    await adapter.connect(config());
    const run = await search(adapter, FLATS);
    expect(run.chunks.length).toBeGreaterThan(0);
    expect(run.pipeline!.apiVersion).toBe("1.4");
  });

  it("a later search that reports another major fails with RETRIEVAL_FAILED naming both", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    remote.setFault({ kind: "api-version", version: "2.0", on: "search" });
    const error = await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
    expect(error.message).toMatch(/2\.0/);
    expect(error.message).toMatch(/major 1\b/);
  });
});

describe("TC-RMT-033 search() maps a response to RetrievedChunk", () => {
  it("one chunk per fused candidate, with text, source and metadata from chunks{}", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    const { chunks } = await search(adapter, FLATS, { budgetTokens: 600 });
    const wire = (await (
      await remote.fetch(`${URL_BASE}/inspect/v1/search`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ query: FLATS, budget: 600, include_text: true }),
      })
    ).json()) as {
      fused: { chunk_id: string; final: number }[];
      chunks: Record<
        string,
        {
          text: string;
          path: string;
          heading_path: string[];
          tags: string[];
          hash: string;
          tokens: number;
        }
      >;
    };
    expect(chunks.map((c) => c.id)).toEqual(wire.fused.map((f) => f.chunk_id));
    for (const [i, chunk] of chunks.entries()) {
      const source = wire.chunks[chunk.id]!;
      expect(chunk).toMatchObject({
        text: source.text,
        source: source.path,
        metadata: {
          path: source.path,
          headingPath: source.heading_path,
          tags: source.tags,
          hash: source.hash,
          tokens: source.tokens,
        },
        rawScore: wire.fused[i]!.final,
        rawMetric: "rank_fusion",
        rank: i + 1,
      });
    }
    expect(chunks[0]!.score).toBe(1);
    expect(chunks.at(-1)!.score).toBe(0);
  });

  it("sends exactly { query, budget, include_text: true } with the bearer token and Accept JSON", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    await search(adapter, FLATS, { budgetTokens: 600 });
    const sent = remote.requests.at(-1)!;
    expect(sent.body).toEqual({ query: FLATS, budget: 600, include_text: true });
    expect(sent.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      accept: "application/json",
      "content-type": "application/json",
    });
    await search(adapter, FLATS);
    expect(remote.requests.at(-1)!.body).toEqual({ query: FLATS, include_text: true });
  });

  it("reports the pipeline: profile, versions, stage counts, budget requested and used", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { pipeline, warnings } = await search(adapter, FLATS, { budgetTokens: 600 });
    expect(warnings).toEqual([]);
    expect(pipeline).toEqual({
      profile: "jalingo-v1",
      apiVersion: "1.1",
      indexVersion: "seeded-2027-01-04T09:12:44Z-a1",
      queryEmbedding: "remote",
      embeddingModel: "seeded-scripted-vectors",
      stages: [
        expect.objectContaining({ id: "keyword", returned: 8 }),
        expect.objectContaining({ id: "vector", returned: 9 }),
      ],
      fusion: { method: "rrf", k: 60, boosts: ["link"] },
      selection: "budget",
      budget: {
        unit: "tokens",
        requested: 600,
        used: 590,
        min: 100,
        max: 4000,
        tokeniser: "seeded-fixed-counts",
      },
      pack: { strategy: "greedy_skip", overheadTokens: 0 },
      repack: "exact",
      score: {
        kind: "rank_fusion",
        normalisation: "min_max",
        min: expect.any(Number),
        max: expect.any(Number),
      },
    });
  });

  it("a budget outside the declared range is a VALIDATION_ERROR naming the range, and nothing is sent", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    const error = await search(adapter, FLATS, { budgetTokens: 5000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toMatch(/100.*4000/);
    expect(remote.requests).toHaveLength(1);
  });
});

describe("TC-RMT-012 stage scores are passed through exactly as returned", () => {
  it("BM25 −9.4, −3.1 and cosine 0.61, −0.2 are carried unchanged", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { chunks } = await search(adapter, WIND);
    const hit = (id: string, stage: string) =>
      byId(chunks, id).provenance!.hits.find((h) => h.stage === stage)!.rawScore;
    expect(hit("c-site-wind-limit", "keyword")).toBe(-9.4);
    expect(hit("c-site-overview", "keyword")).toBe(-3.1);
    expect(hit("c-site-closing-procedure", "vector")).toBe(0.61);
    expect(hit("c-ref-stars", "vector")).toBe(-0.2);
  });
});

describe("TC-RMT-034 provenance for chunks in both lists, one list, boosted and unboosted", () => {
  it("maps hits, fusion and pack", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const wind = (await search(adapter, WIND)).chunks;
    expect(byId(wind, "c-site-dome-ops").provenance!.hits).toEqual([
      { stage: "keyword", rank: 2, rawScore: -6.1 },
      { stage: "vector", rank: 1, rawScore: 0.68 },
    ]);
    expect(byId(wind, "c-site-wind-limit").provenance!.hits).toEqual([
      { stage: "keyword", rank: 1, rawScore: -9.4 },
    ]);
    expect(byId(wind, "c-site-humidity").provenance!.hits).toEqual([
      { stage: "vector", rank: 7, rawScore: 0.54 },
    ]);

    const duty = (await search(adapter, DUTY)).chunks;
    const roster = byId(duty, "c-ops-duty-roster");
    expect(roster.provenance!.fusion).toEqual({
      method: "rrf",
      base: 1 / 75,
      boosts: [{ name: "link", value: 0.004 }],
      final: roster.rawScore,
      rank: roster.rank,
    });
    expect(byId(duty, "c-ops-duty-role").provenance!.fusion.boosts).toEqual([
      { name: "link", value: 0 },
    ]);
    for (const chunk of duty) {
      const { pack } = chunk.provenance!;
      if (pack.decision === "packed") {
        expect(pack).toEqual({
          decision: "packed",
          tokens: chunk.metadata.tokens,
          order: expect.any(Number),
          runningTotal: expect.any(Number),
        });
      } else {
        expect(pack).toEqual({
          decision: "dropped",
          tokens: chunk.metadata.tokens,
          reason: "budget",
          remoteReason: "budget",
        });
      }
    }
  });
});

describe("TC-RMT-035 packed chunks are accepted; dropped chunks are rejected with a reason", () => {
  it("rejected is false exactly for packed chunks; over-budget chunks have reason budget", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { chunks } = await search(adapter, FLATS, { budgetTokens: 600 });
    for (const chunk of chunks) {
      expect(chunk.rejected).toBe(chunk.provenance!.pack.decision === "dropped");
    }
    expect(byId(chunks, "c-calib-flats-exposure").provenance!.pack).toMatchObject({
      decision: "dropped",
      reason: "budget",
    });
  });

  it("the threshold is not consulted", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const at0 = (await search(adapter, FLATS, { threshold: 0 })).chunks.map((c) => c.rejected);
    const at1 = (await search(adapter, FLATS, { threshold: 1 })).chunks.map((c) => c.rejected);
    expect(at0).toEqual(at1);
  });

  it("the archived copy is dropped with reason duplicate", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { chunks } = await search(adapter, DEWAR);
    expect(byId(chunks, "c-cam-dewar-fill-dup").provenance!.pack).toMatchObject({
      decision: "dropped",
      reason: "duplicate",
      remoteReason: "duplicate",
    });
  });

  it("an unknown reason maps to other, keeps the remote word, and warns", async () => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: rewriting(remote, (body) => {
        (body.dropped as { reason: string }[])[0]!.reason = "stale_hash";
      }),
    });
    await adapter.connect(config());
    const { chunks, warnings } = await search(adapter, FLATS);
    expect(byId(chunks, "c-calib-flats-exposure").provenance!.pack).toMatchObject({
      decision: "dropped",
      reason: "other",
      remoteReason: "stale_hash",
    });
    expect(warnings).toEqual([expect.stringMatching(/stale_hash/)]);
  });

  it("a fused chunk in neither list is returned as dropped with reason other, and warns", async () => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: rewriting(remote, (body) => {
        body.dropped = (body.dropped as { chunk_id: string }[]).filter(
          (d) => d.chunk_id !== "c-calib-flats-exposure",
        );
      }),
    });
    await adapter.connect(config());
    const { chunks, warnings } = await search(adapter, FLATS);
    expect(byId(chunks, "c-calib-flats-exposure")).toMatchObject({
      rejected: true,
      provenance: { pack: { decision: "dropped", reason: "other" } },
    });
    expect(warnings).toEqual([expect.stringMatching(/c-calib-flats-exposure/)]);
  });

  it("includeRejected false returns only packed chunks", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { chunks } = await search(adapter, FLATS, { includeRejected: false });
    expect(chunks.map((c) => c.id)).toEqual([
      "c-calib-overview",
      "c-camera-filters",
      "c-calib-flats-twilight",
      "c-calib-bias",
    ]);
    expect(chunks.every((c) => !c.rejected)).toBe(true);
  });
});

describe("TC-RMT-036 response cross-checks: fail on what would make the payload wrong, warn on the rest", () => {
  const failing: [string, (body: Record<string, unknown>) => void, RegExp?][] = [
    [
      "chunks{} missing",
      (body) => {
        delete body.chunks;
      },
      /include_text.*chunks\{\}/,
    ],
    [
      "a repeated chunk_id in fused[]",
      (body) => {
        const fused = body.fused as unknown[];
        fused.push(fused[0]);
      },
    ],
    [
      "a packed id not in fused[]",
      (body) => {
        (body.packed as { chunk_id: string }[])[0]!.chunk_id = "c-not-fused";
      },
    ],
    [
      "201 fused candidates",
      (body) => {
        const fused = body.fused as { chunk_id: string; final: number }[];
        const filler = Array.from({ length: 201 - fused.length }, (_, i) => ({
          chunk_id: `filler-${i}`,
          rrf: 0,
          link_boost: 0,
          final: 0,
        }));
        fused.push(...filler);
      },
    ],
  ];

  it.each(failing)("fails on %s with RETRIEVAL_FAILED", async (_, rewrite, hint) => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({ token: TOKEN, fetch: rewriting(remote, rewrite) });
    await adapter.connect(config());
    const error = await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
    if (hint) expect(`${error.message} ${error.hint}`).toMatch(hint);
  });

  it("a schema failure names at most three paths and no values", async () => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: rewriting(remote, (body) => {
        for (const f of body.fused as Record<string, unknown>[]) f.final = "secret-looking-value";
      }),
    });
    await adapter.connect(config());
    const error = await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
    expect(error.message).not.toMatch(/secret-looking-value/);
    const paths = error.message.match(/fused\.\d+\.final/g) ?? [];
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.length).toBeLessThanOrEqual(3);
    expect(error.hint).toMatch(/newer than profile jalingo-v1/);
  });

  const warning: [string, (body: Record<string, unknown>) => void, RegExp][] = [
    [
      "a different query echoed",
      (body) => {
        body.query = "something else";
      },
      /query/,
    ],
    [
      "fused[] unsorted",
      (body) => {
        (body.fused as unknown[]).reverse();
      },
      /sorted/,
    ],
    [
      "final ≠ rrf + link_boost",
      (body) => {
        (body.fused as { final: number }[])[2]!.final += 0.0001;
        (body.fused as { final: number }[])[2]!.final = Math.min(
          (body.fused as { final: number }[])[2]!.final,
          (body.fused as { final: number }[])[1]!.final,
        );
      },
      /rrf \+ link_boost/,
    ],
    [
      "tokens_used different from the last running_total",
      (body) => {
        body.tokens_used = 999;
      },
      /tokens_used/,
    ],
  ];

  it.each(warning)("succeeds with one warning on %s", async (_, rewrite, message) => {
    const { remote } = setup();
    const adapter = new RemotePipelineAdapter({ token: TOKEN, fetch: rewriting(remote, rewrite) });
    await adapter.connect(config());
    const { chunks, warnings } = await search(adapter, FLATS);
    expect(warnings).toEqual([expect.stringMatching(message)]);
    const finals = chunks.map((c) => c.rawScore);
    expect([...finals].sort((a, b) => b - a)).toEqual(finals);
    expect(chunks.map((c) => c.rank)).toEqual(chunks.map((_, i) => i + 1));
  });
});

describe("TC-RMT-037 transport and HTTP failures map to AdapterError codes with hints", () => {
  const http: [RemoteFault, string, string, RegExp][] = [
    [
      { kind: "status", status: 401 },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /rejected the token in JALINGO_INSPECT_TOKEN/,
    ],
    [
      { kind: "status", status: 403 },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /rejected the token in JALINGO_INSPECT_TOKEN/,
    ],
    [
      { kind: "status", status: 404 },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /No inspection API v1 at this URL/,
    ],
    [{ kind: "status", status: 429 }, "RATE_LIMITED", "RATE_LIMITED", /7 s/],
    [{ kind: "status", status: 503 }, "ADAPTER_CONNECT_FAILED", "RETRIEVAL_FAILED", /503/],
    [
      { kind: "redirect", status: 302, location: "/elsewhere" },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /Redirects are refused; set `url` to the final address/,
    ],
    [
      { kind: "oversized", bytes: 3 * 1024 * 1024 },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /2097152/,
    ],
    [
      { kind: "non-json" },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /newer than profile jalingo-v1/,
    ],
    [
      { kind: "schema-drift" },
      "ADAPTER_CONNECT_FAILED",
      "RETRIEVAL_FAILED",
      /newer than profile jalingo-v1/,
    ],
  ];

  it.each(http)("%o at connect and at search", async (fault, atConnect, atSearch, text) => {
    const { remote, adapter } = setup();
    remote.setFault({ ...fault, on: "health" });
    const connectError = await expectAdapterError(adapter.connect(config()), atConnect);
    expect(`${connectError.message} ${connectError.hint ?? ""}`).toMatch(text);
    expect(`${connectError.message} ${connectError.hint ?? ""}`).not.toContain(TOKEN);

    remote.setFault(undefined);
    await adapter.connect(config());
    remote.setFault({ ...fault, on: "search" });
    const before = remote.requests.length;
    const searchError = await expectAdapterError(search(adapter, FLATS), atSearch);
    expect(`${searchError.message} ${searchError.hint ?? ""}`).toMatch(text);
    expect(remote.requests.length - before).toBe(1);
  });

  it("a 500 body is quoted in at most 200 characters, with the token scrubbed", async () => {
    const { remote } = setup();
    const long = "x".repeat(5000);
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith("/health")) return remote.fetch(input, init);
        return new Response(`failed for Bearer ${TOKEN} ${long}`, { status: 500 });
      }) as typeof fetch,
    });
    await adapter.connect(config());
    const error = await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
    expect(error.message).toMatch(/500/);
    expect(error.message).not.toContain(TOKEN);
    const quoted = /: (.*)$/.exec(error.message)![1]!;
    expect(quoted.length).toBeLessThanOrEqual(200);
  });

  it("the 429 hint includes Retry-After", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    remote.setFault({ kind: "status", status: 429 });
    const error = await expectAdapterError(search(adapter, FLATS), "RATE_LIMITED");
    expect(`${error.message} ${error.hint}`).toMatch(/Retry-After: 7|7 s/);
  });

  const transport: [string, Error, RegExp][] = [
    [
      "ECONNREFUSED",
      new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }),
      /tailscale status/,
    ],
    [
      "ENOTFOUND",
      new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }),
      /tailscale status/,
    ],
    [
      "a TLS error",
      new TypeError("fetch failed", { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } }),
      /tailscale cert/,
    ],
  ];

  it.each(transport)("%s at connect and at search", async (_, failure, hint) => {
    const { remote } = setup();
    let failing = true;
    let calls = 0;
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        if (failing) throw failure;
        return remote.fetch(input, init);
      }) as typeof fetch,
    });
    const connectError = await expectAdapterError(
      adapter.connect(config()),
      "ADAPTER_CONNECT_FAILED",
    );
    expect(connectError.hint).toMatch(hint);
    failing = false;
    await adapter.connect(config());
    failing = true;
    calls = 0;
    const searchError = await expectAdapterError(search(adapter, FLATS), "RETRIEVAL_FAILED");
    expect(searchError.hint).toMatch(hint);
    expect(calls).toBe(1);
  });

  it("a timeout is UPSTREAM_TIMEOUT naming timeoutMs", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config({ timeoutMs: 50 }));
    remote.setFault({ kind: "slow", delayMs: 2000 });
    const error = await expectAdapterError(search(adapter, FLATS), "UPSTREAM_TIMEOUT");
    expect(`${error.message} ${error.hint}`).toMatch(/timeoutMs/);
  });
});

describe("TC-RMT-038 an index version change between connect and search is reported", () => {
  it("warns once and records the new version", async () => {
    const { remote, adapter } = setup();
    await adapter.connect(config());
    remote.setIndexVersion("seeded-reindexed");
    const first = await search(adapter, FLATS);
    expect(first.warnings).toEqual([expect.stringMatching(/index changed since connect/)]);
    expect(first.pipeline!.indexVersion).toBe("seeded-reindexed");
    const second = await search(adapter, FLATS);
    expect(second.warnings).toEqual([]);
  });
});

describe("TC-RMT-039 a query with no candidates returns an empty, well-formed result", () => {
  it("returns [] and an empty pipeline report without warnings", async () => {
    const { adapter } = setup();
    await adapter.connect(config());
    const { chunks, pipeline, warnings } = await search(adapter, "Is there a café on site?");
    expect(chunks).toEqual([]);
    expect(warnings).toEqual([]);
    expect(pipeline!.stages.map((s) => s.returned)).toEqual([0, 0]);
    expect(pipeline!.budget.used).toBe(0);
    expect(pipeline!.repack).toBe("exact");
  });
});

const opts = { topK: 5, threshold: 0.5, includeRejected: true };
const connected = async (deps: Partial<RemotePipelineAdapterDeps> = {}, fault?: RemoteFault) => {
  const remote = createFakeRemotePipeline({ token: TOKEN });
  const adapter = new RemotePipelineAdapter({ token: TOKEN, fetch: remote.fetch, ...deps });
  await adapter.connect(config());
  if (fault) remote.setFault(fault);
  return adapter;
};

describeAdapterContract("RemotePipelineAdapter", () => connected(), {
  query: FLATS,
  duplicateQuery: DEWAR,
  failures: {
    "a network failure": async () => {
      let up = true;
      const remote = createFakeRemotePipeline({ token: TOKEN });
      const adapter = new RemotePipelineAdapter({
        token: TOKEN,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          if (!up) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
          return remote.fetch(input, init);
        }) as typeof fetch,
      });
      await adapter.connect(config());
      up = false;
      return adapter.search(FLATS, opts);
    },
    "an abort": async () => {
      const adapter = await connected({}, { kind: "slow", delayMs: 5000 });
      const caller = new AbortController();
      const pending = adapter.search(FLATS, opts, { warn: () => {}, signal: caller.signal });
      setTimeout(() => caller.abort(), 10);
      return pending;
    },
    "a schema mismatch": async () =>
      (await connected({}, { kind: "schema-drift" })).search(FLATS, opts),
    "a size-cap abort": async () =>
      (await connected({}, { kind: "oversized", bytes: 3 * 1024 * 1024 })).search(FLATS, opts),
    "search before connect": async () =>
      new RemotePipelineAdapter({ token: TOKEN }).search(FLATS, opts),
  },
});
