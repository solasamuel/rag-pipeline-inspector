import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { METRIC_SET, METRIC_SET_QUERY_VECTOR, StaticEmbeddingProvider } from "@rpi/testing";
import { describe, expect, it } from "vitest";
import { SupabaseAdapter } from "../../src";
import type { SearchContext } from "../../src";
import { describeAdapterContract } from "./contract";

interface Row {
  id: number;
  content: string;
  metadata: Record<string, unknown> | null;
  embedding: number[];
}

const metricRows: Row[] = METRIC_SET.map((m, i) => ({
  id: i + 1,
  content: m.text,
  metadata: { source: m.source },
  embedding: m.embedding,
}));

const cosine = (a: number[], b: number[]) => {
  const dot = a.reduce((s, x, i) => s + x * b[i]!, 0);
  const norm = Math.hypot(...a) * Math.hypot(...b);
  return norm === 0 ? Number.NaN : dot / norm;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A PostgREST double that evaluates sql/match_documents.sql semantics over `rows`. */
function fakePostgrest(
  rows: Row[],
  {
    rpcName = "match_documents",
    dimensions = 3,
    status,
  }: { rpcName?: string; dimensions?: number; status?: () => Response | undefined } = {},
) {
  const calls: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body, headers: new Headers(init?.headers) });
    const override = status?.();
    if (override) return override;
    if (!url.endsWith(`/rest/v1/rpc/${rpcName}`)) {
      return json(
        {
          code: "PGRST202",
          message: `Could not find the function public.${url.split("/").pop()}(match_count, match_threshold, query_embedding) in the schema cache`,
          details: null,
          hint: null,
        },
        404,
      );
    }
    const query = body.query_embedding as number[];
    if (query.length !== dimensions) {
      return json(
        { code: "22000", message: `expected ${dimensions} dimensions, not ${query.length}` },
        400,
      );
    }
    const matches = rows
      .map((r) => ({ ...r, similarity: cosine(query, r.embedding) }))
      .filter((r) => r.similarity > (body.match_threshold as number))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, body.match_count as number)
      .map(({ id, content, metadata, similarity }) => ({ id, content, metadata, similarity }));
    return json(matches);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const jwt = (payload: Record<string, unknown>) =>
  ["header", Buffer.from(JSON.stringify(payload)).toString("base64url"), "signature"].join(".");

const ANON_KEY = jwt({ role: "anon", iss: "supabase" });

async function connected(
  options: Record<string, unknown> = {},
  postgrest = fakePostgrest(metricRows),
  vector = METRIC_SET_QUERY_VECTOR,
) {
  const adapter = new SupabaseAdapter({
    embeddings: new StaticEmbeddingProvider(vector),
    fetch: postgrest.fetch,
  });
  await adapter.connect({
    id: "supa",
    kind: "supabase",
    options: { url: "https://proj.supabase.co", key: ANON_KEY, embeddingDimensions: 3, ...options },
  });
  return { adapter, calls: postgrest.calls };
}

describeAdapterContract("SupabaseAdapter", async () => (await connected()).adapter);

describe("TC-ADP-015 SupabaseAdapter calls RPC with threshold -1 and over-fetch count", () => {
  it("posts query_embedding, match_threshold -1 and match_count topK × 3", async () => {
    const { adapter, calls } = await connected();
    calls.length = 0;
    await adapter.search("q", { topK: 4, threshold: 0.7, includeRejected: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://proj.supabase.co/rest/v1/rpc/match_documents");
    expect(calls[0]!.body).toEqual({
      query_embedding: METRIC_SET_QUERY_VECTOR,
      match_threshold: -1,
      match_count: 12,
    });
    expect(calls[0]!.headers.get("apikey")).toBe(ANON_KEY);
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${ANON_KEY}`);
  });

  it("checks connectivity with a zero vector and match_count 1", async () => {
    const { calls } = await connected({ rpcName: "match_documents" });
    expect(calls[0]!.body).toEqual({
      query_embedding: [0, 0, 0],
      match_threshold: -1,
      match_count: 1,
    });
  });
});

describe("TC-ADP-016 SupabaseAdapter returns negatively similar rows as rejected", () => {
  it("keeps the -0.6 row with score 0, rejected, ordered by similarity", async () => {
    const { adapter } = await connected();
    const results = await adapter.search("q", { topK: 5, threshold: 0.7, includeRejected: true });
    expect(results.map((c) => c.id)).toEqual(["1", "2", "3", "4", "5"]);
    const opposite = results.find((c) => c.text === "opposite")!;
    expect(opposite).toMatchObject({ score: 0, rejected: true, rawMetric: "cosine_similarity" });
    expect(opposite.rawScore).toBeCloseTo(-0.6, 9);
    expect(results[0]).toMatchObject({ source: "m1.md", rejected: false });
  });

  it("ships sql/match_documents.sql with threshold-friendly, index-friendly SQL", async () => {
    const sql = await readFile(
      fileURLToPath(new URL("../../../../sql/match_documents.sql", import.meta.url)),
      "utf8",
    );
    expect(sql).toMatch(/create or replace function match_documents/i);
    expect(sql).toMatch(/order by embedding <=> query_embedding/i);
    expect(sql).toMatch(/MUST equal your embedding model's dimension/);
  });
});

describe("TC-ADP-017 SupabaseAdapter score mapping clamp vs rescale", () => {
  const rows: Row[] = [-0.6, 0, 0.8].map((cos, i) => ({
    id: i + 1,
    content: `row ${cos}`,
    metadata: {},
    embedding: [cos, Math.sqrt(1 - cos * cos), 0],
  }));
  const scores = async (scoreMapping?: string) => {
    const { adapter } = await connected(scoreMapping ? { scoreMapping } : {}, fakePostgrest(rows));
    const results = await adapter.search("q", { topK: 3, threshold: 0, includeRejected: true });
    return [-0.6, 0, 0.8].map((cos) => results.find((c) => c.text === `row ${cos}`)!.score);
  };

  it("clamps by default", async () => {
    const values = await scores();
    [0, 0, 0.8].forEach((s, i) => expect(values[i]).toBeCloseTo(s, 9));
  });

  it("rescales (s + 1) / 2 when configured", async () => {
    const values = await scores("rescale");
    [0.2, 0.5, 0.9].forEach((s, i) => expect(values[i]).toBeCloseTo(s, 9));
  });
});

describe("TC-ADP-018 SupabaseAdapter missing RPC points to SQL file", () => {
  it("fails to connect with a hint referencing sql/match_documents.sql", async () => {
    await expect(
      connected(
        { rpcName: "match_docs" },
        fakePostgrest(metricRows, { rpcName: "match_documents" }),
      ),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/match_docs/),
      hint: expect.stringMatching(/sql\/match_documents\.sql/),
    });
  });

  it("reports rejected credentials", async () => {
    const postgrest = fakePostgrest(metricRows, {
      status: () =>
        json({ message: "Invalid API key", hint: "Double check your Supabase key" }, 401),
    });
    await expect(connected({}, postgrest)).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/Invalid API key/),
      hint: expect.stringMatching(/anon key/),
    });
  });

  it("reports a function dimension that differs from embeddingDimensions", async () => {
    const postgrest = fakePostgrest(metricRows, { dimensions: 1536 });
    await expect(connected({}, postgrest)).rejects.toMatchObject({
      code: "EMBEDDING_DIMENSION_MISMATCH",
      message: expect.stringMatching(/expected 1536 dimensions, not 3/),
    });
  });

  it("refuses a query embedding of the wrong size before calling the RPC", async () => {
    const { adapter, calls } = await connected({}, fakePostgrest(metricRows), [0.1, 0.2, 0.3, 0.4]);
    calls.length = 0;
    await expect(
      adapter.search("q", { topK: 5, threshold: 0.7, includeRejected: true }),
    ).rejects.toMatchObject({
      code: "EMBEDDING_DIMENSION_MISMATCH",
      message: expect.stringMatching(/4 dimensions.*embeddingDimensions is 3/),
    });
    expect(calls).toHaveLength(0);
  });

  it("reports an unreachable project URL", async () => {
    const adapter = new SupabaseAdapter({
      embeddings: new StaticEmbeddingProvider(METRIC_SET_QUERY_VECTOR),
      fetch: (async () => {
        throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
      }) as typeof globalThis.fetch,
    });
    await expect(
      adapter.connect({
        id: "s",
        kind: "supabase",
        options: { url: "http://127.0.0.1:1", key: ANON_KEY, embeddingDimensions: 3 },
      }),
    ).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/Cannot reach Supabase at 127\.0\.0\.1:1/),
      hint: expect.stringMatching(/options\.url/),
    });
  });

  it("validates options", async () => {
    await expect(connected({ embeddingDimensions: undefined })).rejects.toMatchObject({
      code: "ADAPTER_CONNECT_FAILED",
      message: expect.stringMatching(/options\.embeddingDimensions/),
    });
  });
});

describe("TC-ADP-019 SupabaseAdapter warns on service-role key", () => {
  const collect = () => {
    const warnings = new Set<string>();
    const context: SearchContext = { warn: (w) => warnings.add(w) };
    return { warnings, context };
  };

  it.each([
    ["a JWT with role service_role", jwt({ role: "service_role" })],
    ["a secret API key", "sb_secret_abcdefghijklmnop"],
  ])("warns for %s", async (_label, key) => {
    const { adapter } = await connected({ key });
    const { warnings, context } = collect();
    await adapter.search("q", { topK: 2, threshold: 0.7, includeRejected: true }, context);
    expect([...warnings]).toEqual([
      expect.stringMatching(/service-role.*anon key.*RLS read policy/i),
    ]);
  });

  it("does not warn for an anon key", async () => {
    const { adapter } = await connected();
    const { warnings, context } = collect();
    await adapter.search("q", { topK: 2, threshold: 0.7, includeRejected: true }, context);
    expect(warnings.size).toBe(0);
  });
});

/**
 * TK-03.04.05: runs against a real PostgREST + pgvector with sql/match_documents.sql (vector(3))
 * installed and TD-METRIC-SET seeded, when RPI_IT_SUPABASE_URL and RPI_IT_SUPABASE_KEY are set.
 */
describe.runIf(process.env.RPI_IT_SUPABASE_URL && process.env.RPI_IT_SUPABASE_KEY)(
  "TC-ADP-016 (integration) real pgvector",
  () => {
    it("returns the negatively similar row as rejected", async () => {
      const adapter = new SupabaseAdapter({
        embeddings: new StaticEmbeddingProvider(METRIC_SET_QUERY_VECTOR),
      });
      await adapter.connect({
        id: "it",
        kind: "supabase",
        options: {
          url: process.env.RPI_IT_SUPABASE_URL,
          key: process.env.RPI_IT_SUPABASE_KEY,
          embeddingDimensions: 3,
        },
      });
      const results = await adapter.search("q", { topK: 5, threshold: 0.7, includeRejected: true });
      expect(results).toHaveLength(METRIC_SET.length);
      expect(results.at(-1)).toMatchObject({ score: 0, rejected: true });
      expect(results.at(-1)!.rawScore).toBeCloseTo(-0.6, 6);
    });
  },
);
