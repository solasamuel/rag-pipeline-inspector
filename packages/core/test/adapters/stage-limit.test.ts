import {
  AdapterCapabilitiesSchema,
  AdapterError,
  InspectionPayloadSchema,
  RetrievalPipelineInfoSchema,
  resolveQueryRequest,
} from "@rpi/shared";
import type { AdapterConfig, RetrievalPipelineInfo } from "@rpi/shared";
import {
  SEEDED_CORPUS,
  createFakeRemotePipeline,
  keywordOnlyRemoteCorpus,
  referenceHealth,
} from "@rpi/testing";
import type { FakeRemotePipeline, SeededCorpus } from "@rpi/testing";
import { afterEach, describe, expect, it } from "vitest";
import { RemotePipelineAdapter } from "../../src/adapters";
import { runInspection } from "../../src";
import { describeAdapterContract } from "./contract";

const TOKEN = "seeded-inspection-token-0123456789";
const WIND = "What is the dome's wind limit?";
const DEWAR = "How do I fill the camera dewar with liquid nitrogen?";

const config: AdapterConfig = {
  id: "jalingo",
  kind: "remote-pipeline",
  options: {
    url: "https://envy.example-tailnet.ts.net",
    profile: "jalingo-v1",
    tokenEnv: "JALINGO_INSPECT_TOKEN",
  },
};

const fakes: FakeRemotePipeline[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

function serve(corpus: SeededCorpus) {
  const remote = createFakeRemotePipeline({ token: TOKEN, corpus });
  fakes.push(remote);
  return { remote, adapter: new RemotePipelineAdapter({ token: TOKEN, fetch: remote.fetch }) };
}

describe("TC-RMT-064 the fake remote pipeline serves a keyword-only build", () => {
  it("declares vector limit 0 and returns an empty vector list", async () => {
    const { remote } = serve(keywordOnlyRemoteCorpus());
    const health = (await (
      await remote.fetch("https://fake.invalid/inspect/v1/health", {
        headers: { authorization: `Bearer ${TOKEN}` },
      })
    ).json()) as { pipeline: { keyword: { limit: number }; vector: { limit: number } } };
    expect(health.pipeline.vector.limit).toBe(0);
    expect(health.pipeline.keyword.limit).toBe(
      referenceHealth(SEEDED_CORPUS).pipeline.keyword.limit,
    );
    for (const { query } of SEEDED_CORPUS.queries) {
      const search = (await (
        await remote.fetch("https://fake.invalid/inspect/v1/search", {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ query, include_text: true }),
        })
      ).json()) as { vector: unknown[]; keyword: unknown[] };
      expect(search.vector, query).toEqual([]);
    }
  });

  it("produces a run whose payload validates", async () => {
    const { adapter } = serve(keywordOnlyRemoteCorpus());
    await adapter.connect(config);
    const resolved = resolveQueryRequest(
      { query: WIND, adapterId: "jalingo" },
      { model: "claude-sonnet-5-5", maxTokens: 1024 },
    );
    const payload = await runInspection(
      {
        getAdapter: async () => adapter,
        claude: { generate: () => Promise.reject(new Error("a skipped run must not generate")) },
      },
      { query: WIND, ...resolved },
    );
    const parsed = InspectionPayloadSchema.safeParse(payload);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(payload.metadata.pipeline?.stages.map((s) => [s.id, s.limit, s.returned])).toEqual([
      ["keyword", 20, expect.any(Number)],
      ["vector", 0, 0],
    ]);
  });
});

describe("TC-RMT-063 the profile and the shared schemas apply the same stage limit rule", () => {
  it("connects to vector limit 0 and reports capabilities and pipeline info that validate", async () => {
    const { adapter } = serve(keywordOnlyRemoteCorpus());
    await adapter.connect(config);
    const capabilities = adapter.capabilities();
    expect(AdapterCapabilitiesSchema.safeParse(capabilities).success).toBe(true);
    expect(capabilities.stages?.find((s) => s.id === "vector")?.limit).toBe(0);

    let info: RetrievalPipelineInfo | undefined;
    await adapter.search(
      WIND,
      { topK: 5, threshold: 0.5, includeRejected: true },
      { warn: () => {}, reportPipeline: (reported) => (info = reported) },
    );
    expect(RetrievalPipelineInfoSchema.safeParse(info).success).toBe(true);
    expect(info?.stages.find((s) => s.id === "vector")).toMatchObject({ limit: 0, returned: 0 });
  });

  it("fails at connect, not at the first run, on a negative limit", async () => {
    const corpus = structuredClone(SEEDED_CORPUS);
    corpus.pipeline.keywordLimit = -1;
    const { adapter } = serve(corpus);
    const error = await adapter.connect(config).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ code: "ADAPTER_CONNECT_FAILED" });
    expect((error as Error).message).toMatch(/pipeline\.keyword\.limit/);
  });
});

describeAdapterContract(
  "RemotePipelineAdapter (keyword-only build)",
  async () => {
    const adapter = new RemotePipelineAdapter({
      token: TOKEN,
      fetch: createFakeRemotePipeline({ token: TOKEN, corpus: keywordOnlyRemoteCorpus() }).fetch,
    });
    await adapter.connect(config);
    return adapter;
  },
  { query: WIND, duplicateQuery: DEWAR },
);
