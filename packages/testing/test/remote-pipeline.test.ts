import { afterEach, describe, expect, it } from "vitest";
import {
  SEEDED_CORPUS,
  SEEDED_QUERIES,
  createFakeRemotePipeline,
  reciprocalRank,
  referenceHealth,
  referenceSearch,
} from "../src";
import type { FakeRemotePipeline, RemoteFault, SeededCorpus } from "../src";

const TOKEN = "seeded-inspection-token-0123456789";
const fakes: FakeRemotePipeline[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const fake = (options: Partial<Parameters<typeof createFakeRemotePipeline>[0]> = {}) => {
  const created = createFakeRemotePipeline({ token: TOKEN, ...options });
  fakes.push(created);
  return created;
};

const search = (query: string, budget?: number) => ({
  method: "POST",
  headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify({ query, ...(budget !== undefined ? { budget } : {}), include_text: true }),
});
const health = { headers: { authorization: `Bearer ${TOKEN}` } };

const FLATS = "What exposure time should I use for flat fields?";
const WIND = "What is the dome's wind limit?";
const DUTY = "Who is the duty astronomer and how do I reach them?";
const DEWAR = "How do I fill the camera dewar with liquid nitrogen?";
const PUBLIC = "When are the public observing nights?";

interface Wire {
  api_version: string;
  index_version: string;
  query: string;
  budget_tokens: number;
  tokens_used: number;
  keyword: { chunk_id: string; rank: number; bm25: number }[];
  vector: { chunk_id: string; rank: number; cosine: number }[];
  fused: { chunk_id: string; rrf: number; link_boost: number; final: number }[];
  packed: { chunk_id: string; tokens: number; running_total: number }[];
  dropped: { chunk_id: string; reason: string }[];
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
}

describe("TC-RMT-047 the fake remote pipeline is deterministic", () => {
  it("answers byte-identically on repeats and in both forms", async () => {
    const remote = fake();
    const url = await remote.listen();
    const viaHandler = [
      await (await remote.fetch(`${url}/inspect/v1/search`, search(FLATS))).text(),
      await (await remote.fetch(`${url}/inspect/v1/search`, search(FLATS))).text(),
    ];
    const viaListener = [
      await (await fetch(`${url}/inspect/v1/search`, search(FLATS))).text(),
      await (await fetch(`${url}/inspect/v1/search`, search(FLATS))).text(),
    ];
    expect(new Set([...viaHandler, ...viaListener]).size).toBe(1);
    const healthTexts = [
      await (await remote.fetch(`${url}/inspect/v1/health`, health)).text(),
      await (await fetch(`${url}/inspect/v1/health`, health)).text(),
    ];
    expect(healthTexts[0]).toBe(healthTexts[1]);
  });

  it("returns the same candidate lists at every budget; only the packing differs", async () => {
    const remote = fake();
    const at = async (budget: number) =>
      (await (
        await remote.fetch("http://fake/inspect/v1/search", search(FLATS, budget))
      ).json()) as Wire;
    const [b300, b600, b1200] = [await at(300), await at(600), await at(1200)];
    for (const other of [b600, b1200]) {
      expect(other.keyword).toEqual(b300.keyword);
      expect(other.vector).toEqual(b300.vector);
      expect(other.fused).toEqual(b300.fused);
      expect(other.chunks).toEqual(b300.chunks);
    }
    expect(b300.packed.map((p) => p.chunk_id)).toEqual(["c-calib-overview", "c-calib-bias"]);
    expect(b600.packed.map((p) => p.chunk_id)).toEqual([
      "c-calib-overview",
      "c-camera-filters",
      "c-calib-flats-twilight",
      "c-calib-bias",
    ]);
    expect(b1200.packed).toHaveLength(6);
    expect([b300.tokens_used, b600.tokens_used, b1200.tokens_used]).toEqual([300, 590, 1193]);
  });
});

describe("TC-RMT-048 reference pipeline arithmetic matches hand-computed values", () => {
  it("reciprocal rank fusion with k = 60", () => {
    expect(Math.abs(reciprocalRank([1, 3]) - (1 / 61 + 1 / 63))).toBeLessThan(1e-12);
    expect(reciprocalRank([1, 3])).toBeCloseTo(0.032266, 6);
    expect(reciprocalRank([20])).toBe(1 / 80);
    expect(reciprocalRank([undefined, 7])).toBe(1 / 67);
  });

  it("a chunk at keyword rank 3 and vector rank 1 gets 1/63 + 1/61", () => {
    const wire = referenceSearch(SEEDED_CORPUS, FLATS) as unknown as Wire;
    const filters = wire.fused.find((f) => f.chunk_id === "c-camera-filters")!;
    expect(Math.abs(filters.rrf - (1 / 63 + 1 / 61))).toBeLessThan(1e-12);
    expect(filters.final).toBe(filters.rrf);
  });

  it("a chunk linked from a top-3 candidate gets final = rrf + 0.004", () => {
    const wire = referenceSearch(SEEDED_CORPUS, DUTY) as unknown as Wire;
    const roster = wire.fused.find((f) => f.chunk_id === "c-ops-duty-roster")!;
    expect(roster.rrf).toBe(1 / 75);
    expect(roster.link_boost).toBe(0.004);
    expect(roster.final).toBe(roster.rrf + 0.004);
  });

  it("packs 180, 150, 310 and 140 tokens at 600 under greedy_skip and greedy_stop", () => {
    const tiny = (strategy: "greedy_skip" | "greedy_stop"): SeededCorpus => ({
      ...SEEDED_CORPUS,
      pipeline: { ...SEEDED_CORPUS.pipeline, pack: { ...SEEDED_CORPUS.pipeline.pack, strategy } },
      chunks: [180, 150, 310, 140].map((tokens, i) => ({
        id: `t${i + 1}`,
        path: `notes/t${i + 1}.md`,
        headingPath: [],
        tags: [],
        tokens,
        text: `chunk ${i + 1}`,
        hash: `h${i + 1}`,
        links: [],
      })),
      queries: [
        {
          query: "tiny",
          scenario: "arithmetic",
          keyword: [],
          vector: [1, 2, 3, 4].map((n) => [`t${n}`, 0.9 - n / 10] as [string, number]),
        },
      ],
    });
    const skip = referenceSearch(tiny("greedy_skip"), "tiny", 600) as unknown as Wire;
    expect(skip.packed).toEqual([
      { chunk_id: "t1", tokens: 180, running_total: 180 },
      { chunk_id: "t2", tokens: 150, running_total: 330 },
      { chunk_id: "t4", tokens: 140, running_total: 470 },
    ]);
    expect(skip.dropped).toEqual([{ chunk_id: "t3", reason: "budget" }]);
    expect(skip.tokens_used).toBe(470);
    const stop = referenceSearch(tiny("greedy_stop"), "tiny", 600) as unknown as Wire;
    expect(stop.packed.map((p) => p.running_total)).toEqual([180, 330]);
    expect(stop.dropped.map((d) => d.chunk_id)).toEqual(["t3", "t4"]);
  });
});

describe("TD-REMOTE-CORPUS reproduces five diagnosable scenarios", () => {
  const run = (query: string, budget?: number) =>
    referenceSearch(SEEDED_CORPUS, query, budget) as unknown as Wire;
  const packedIds = (wire: Wire) => wire.packed.map((p) => p.chunk_id);

  it("has about forty chunks with paths, heading paths, tags, hashes and token counts", () => {
    expect(SEEDED_CORPUS.chunks).toHaveLength(40);
    for (const chunk of SEEDED_CORPUS.chunks) {
      expect(chunk.path).toMatch(/\.md$/);
      expect(chunk.headingPath.length).toBeGreaterThan(0);
      expect(chunk.hash).toMatch(/^[0-9a-f]{16}$/);
      expect(chunk.tokens).toBeGreaterThan(0);
    }
    expect(SEEDED_QUERIES.map((q) => q.scenario)).toEqual([
      "budget-cutoff",
      "keyword-only",
      "link-boost",
      "duplicate-drop",
      "everything-fits",
    ]);
  });

  it("budget cut-off: the flat-field answer is the next in line, 173 tokens short at 600", () => {
    const wire = run(FLATS);
    expect(wire.budget_tokens).toBe(600);
    expect(packedIds(wire)).not.toContain("c-calib-flats-exposure");
    expect(wire.dropped[0]).toEqual({ chunk_id: "c-calib-flats-exposure", reason: "budget" });
    const before = wire.packed.filter(
      (p) => wire.fused.findIndex((f) => f.chunk_id === p.chunk_id) < 2,
    );
    expect(before.at(-1)!.running_total + wire.chunks["c-calib-flats-exposure"]!.tokens - 600).toBe(
      173,
    );
    expect(packedIds(run(FLATS, 800))).toContain("c-calib-flats-exposure");
  });

  it("keyword-only: the wind limit is keyword rank 1, not in the vector list, fused rank 7, not packed", () => {
    const wire = run(WIND);
    expect(wire.keyword[0]).toMatchObject({ chunk_id: "c-site-wind-limit", rank: 1 });
    expect(wire.vector.some((v) => v.chunk_id === "c-site-wind-limit")).toBe(false);
    expect(wire.fused.findIndex((f) => f.chunk_id === "c-site-wind-limit") + 1).toBe(7);
    expect(wire.fused[6]).toMatchObject({ rrf: 1 / 61, link_boost: 0, final: 1 / 61 });
    expect(packedIds(wire)).not.toContain("c-site-wind-limit");
  });

  it("link boost: the duty roster is packed only because of its boost; six chunks are packed", () => {
    const wire = run(DUTY);
    expect(packedIds(wire)).toHaveLength(6);
    expect(packedIds(wire)).toContain("c-ops-duty-roster");
    const unboosted: SeededCorpus = {
      ...SEEDED_CORPUS,
      pipeline: { ...SEEDED_CORPUS.pipeline, linkBoost: 0 },
    };
    expect(packedIds(referenceSearch(unboosted, DUTY) as unknown as Wire)).not.toContain(
      "c-ops-duty-roster",
    );
  });

  it("duplicate drop: the archived copy is dropped as a duplicate, and stays dropped at any budget", () => {
    for (const budget of [600, 4000]) {
      expect(run(DEWAR, budget).dropped).toContainEqual({
        chunk_id: "c-cam-dewar-fill-dup",
        reason: "duplicate",
      });
    }
  });

  it("everything fits: every candidate is packed", () => {
    const wire = run(PUBLIC);
    expect(wire.dropped).toEqual([]);
    expect(packedIds(wire)).toEqual(wire.fused.map((f) => f.chunk_id));
    expect(wire.tokens_used).toBe(310);
  });

  it("an unknown query returns an empty, well-formed result", () => {
    const wire = run("Is there a café on site?");
    expect(wire).toMatchObject({
      keyword: [],
      vector: [],
      fused: [],
      packed: [],
      dropped: [],
      chunks: {},
      tokens_used: 0,
    });
  });

  it("states the wire invariants: sorted fused list, every fused chunk packed or dropped, tokens used", () => {
    for (const { query } of SEEDED_QUERIES) {
      const wire = run(query);
      const finals = wire.fused.map((f) => f.final);
      expect([...finals].sort((a, b) => b - a)).toEqual(finals);
      const decided = [
        ...wire.packed.map((p) => p.chunk_id),
        ...wire.dropped.map((d) => d.chunk_id),
      ];
      expect(decided.sort()).toEqual(wire.fused.map((f) => f.chunk_id).sort());
      expect(wire.tokens_used).toBe(wire.packed.at(-1)?.running_total ?? 0);
      expect(Object.keys(wire.chunks).sort()).toEqual(wire.fused.map((f) => f.chunk_id).sort());
    }
  });

  it("the health document declares the pipeline and the seeded test corpus", () => {
    expect(referenceHealth(SEEDED_CORPUS)).toEqual({
      api_version: "1.1",
      index_version: SEEDED_CORPUS.indexVersion,
      embedding_model: SEEDED_CORPUS.embeddingModel,
      pipeline: {
        keyword: { engine: "fts5", metric: "bm25", limit: 20 },
        vector: { metric: "cosine", limit: 20 },
        fusion: { method: "rrf", k: 60, boosts: ["link"], final: "rrf + link_boost" },
        pack: {
          strategy: "greedy_skip",
          overhead_tokens: 0,
          tokeniser: SEEDED_CORPUS.tokeniser,
          default_budget: 600,
          min_budget: 100,
          max_budget: 4000,
        },
      },
      corpus: { kind: "seeded-test", id: "halden-ridge-seeded-v1" },
    });
  });
});

describe("TC-RMT-050 the fake requires the bearer token and produces each scripted fault", () => {
  const call = async (remote: FakeRemotePipeline, path: string, init: RequestInit) =>
    remote.fetch(`http://fake.test${path}`, init);

  it("401 with the error envelope without the token or with a wrong one; 200 with the right one", async () => {
    const remote = fake();
    for (const init of [
      {},
      { headers: { authorization: "Bearer wrong-token-0123456789abc" } },
    ] as RequestInit[]) {
      for (const path of ["/inspect/v1/health", "/inspect/v1/search"]) {
        const res = await call(remote, path, {
          ...init,
          method: path.endsWith("search") ? "POST" : "GET",
        });
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({
          error: { code: "unauthorized", message: expect.any(String) },
        });
      }
    }
    expect((await call(remote, "/inspect/v1/health", health)).status).toBe(200);
    expect((await call(remote, "/inspect/v1/search", search(FLATS))).status).toBe(200);
  });

  it("400 for a budget outside the declared range; the default when omitted", async () => {
    const remote = fake();
    expect((await call(remote, "/inspect/v1/search", search(FLATS, 50))).status).toBe(400);
    const res = await call(remote, "/inspect/v1/search", search(FLATS));
    expect(((await res.json()) as Wire).budget_tokens).toBe(600);
  });

  it("records each request's method, path, headers and body", async () => {
    const remote = fake();
    await call(remote, "/inspect/v1/search", {
      ...search(FLATS),
      headers: { ...search(FLATS).headers, "x-jalingo-trace-id": "run-1" },
    });
    expect(remote.requests).toEqual([
      {
        method: "POST",
        path: "/inspect/v1/search",
        headers: expect.objectContaining({ "x-jalingo-trace-id": "run-1" }),
        body: { query: FLATS, include_text: true },
        aborted: false,
      },
    ]);
  });

  const faults: [RemoteFault, (res: Response) => Promise<void>][] = [
    [{ kind: "status", status: 401 }, async (r) => expect(r.status).toBe(401)],
    [{ kind: "status", status: 403 }, async (r) => expect(r.status).toBe(403)],
    [{ kind: "status", status: 404 }, async (r) => expect(r.status).toBe(404)],
    [
      { kind: "status", status: 429 },
      async (r) => {
        expect(r.status).toBe(429);
        expect(r.headers.get("retry-after")).toBe("7");
      },
    ],
    [{ kind: "status", status: 500 }, async (r) => expect(r.status).toBe(500)],
    [{ kind: "status", status: 503 }, async (r) => expect(r.status).toBe(503)],
    [
      { kind: "redirect", status: 302, location: "/inspect/v1/moved" },
      async (r) => {
        expect(r.status).toBe(302);
        expect(r.headers.get("location")).toBe("/inspect/v1/moved");
      },
    ],
    [
      { kind: "redirect", status: 307, location: "http://127.0.0.1:9/inspect/v1/search" },
      async (r) => expect(r.headers.get("location")).toBe("http://127.0.0.1:9/inspect/v1/search"),
    ],
    [
      { kind: "oversized", bytes: 1024 * 1024 },
      async (r) => {
        expect(r.headers.get("content-length")).toBe(String(1024 * 1024));
        expect((await r.arrayBuffer()).byteLength).toBe(1024 * 1024);
      },
    ],
    [
      { kind: "oversized", bytes: 1024 * 1024, contentLength: "none" },
      async (r) => {
        expect(r.headers.get("content-length")).toBeNull();
        expect((await r.arrayBuffer()).byteLength).toBe(1024 * 1024);
      },
    ],
    [
      { kind: "oversized", bytes: 1024 * 1024, contentLength: 100 },
      async (r) => expect(r.headers.get("content-length")).toBe("100"),
    ],
    [
      { kind: "non-json" },
      async (r) => {
        expect(r.headers.get("content-type")).toMatch(/text\/html/);
        expect(await r.text()).toMatch(/<html/);
      },
    ],
    [
      { kind: "truncated-json" },
      async (r) => {
        const text = await r.text();
        expect(() => JSON.parse(text) as unknown).toThrow();
      },
    ],
    [
      { kind: "schema-drift" },
      async (r) => {
        const body = (await r.json()) as Record<string, unknown>;
        expect(body).not.toHaveProperty("fused");
        expect(body).toHaveProperty("fusion");
      },
    ],
    [
      { kind: "api-version", version: "2.0" },
      async (r) => expect(((await r.json()) as Wire).api_version).toBe("2.0"),
    ],
    [
      { kind: "missing-text" },
      async (r) => expect((await r.json()) as Wire).not.toHaveProperty("chunks"),
    ],
    [
      { kind: "token-echo" },
      async (r) => {
        expect(r.status).toBe(500);
        expect(await r.text()).toContain(`Bearer ${TOKEN}`);
      },
    ],
  ];

  it.each(faults)("fault %o", async (fault, check) => {
    const remote = fake();
    remote.setFault(fault);
    await check(await call(remote, "/inspect/v1/search", search(FLATS)));
    remote.setFault(undefined);
    expect((await call(remote, "/inspect/v1/search", search(FLATS))).status).toBe(200);
  });

  it("a fault can target health only", async () => {
    const remote = fake();
    remote.setFault({ kind: "status", status: 503, on: "health" });
    expect((await call(remote, "/inspect/v1/health", health)).status).toBe(503);
    expect((await call(remote, "/inspect/v1/search", search(FLATS))).status).toBe(200);
  });

  it("a slow response can be aborted, and the fake records that it was", async () => {
    const remote = fake();
    const url = await remote.listen();
    remote.setFault({ kind: "slow", delayMs: 5000 });
    const caller = new AbortController();
    const pending = fetch(`${url}/inspect/v1/search`, { ...search(FLATS), signal: caller.signal });
    await expect.poll(() => remote.requests.length).toBe(1);
    caller.abort();
    await expect(pending).rejects.toThrow();
    await expect.poll(() => remote.requests[0]!.aborted).toBe(true);
  });

  it("the listener serves an oversized body with and without Content-Length", async () => {
    const remote = fake();
    const url = await remote.listen();
    for (const contentLength of [undefined, "none"] as const) {
      remote.setFault({
        kind: "oversized",
        bytes: 300_000,
        ...(contentLength ? { contentLength } : {}),
      });
      const res = await fetch(`${url}/inspect/v1/search`, search(FLATS));
      expect(res.headers.get("content-length")).toBe(contentLength ? null : "300000");
      expect((await res.arrayBuffer()).byteLength).toBe(300_000);
    }
  });

  it("the index version can be changed between calls", async () => {
    const remote = fake();
    remote.setIndexVersion("seeded-reindexed");
    const res = await call(remote, "/inspect/v1/search", search(FLATS));
    expect(((await res.json()) as Wire).index_version).toBe("seeded-reindexed");
  });
});
