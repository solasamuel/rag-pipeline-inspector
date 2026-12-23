import {
  AdapterCapabilitiesSchema,
  AdapterError,
  InspectionPayloadSchema,
  LIMITS,
  ValidationError,
  resolveQueryRequest,
} from "@rpi/shared";
import type { AdapterConfig } from "@rpi/shared";
import { SEEDED_CORPUS, createFakeRemotePipeline } from "@rpi/testing";
import type { FakeRemotePipeline, SeededCorpus } from "@rpi/testing";
import { afterEach, describe, expect, it } from "vitest";
import { RemotePipelineAdapter } from "../../src/adapters";
import { runInspection } from "../../src";

const TOKEN = "seeded-inspection-token-0123456789";
const FLATS = "What exposure time should I use for flat fields?";
const CAP = LIMITS.budgetTokensMax;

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

function withBudgets(pack: Partial<SeededCorpus["pipeline"]["pack"]>): SeededCorpus {
  const corpus = structuredClone(SEEDED_CORPUS);
  Object.assign(corpus.pipeline.pack, pack);
  return corpus;
}

function serve(corpus: SeededCorpus, rewriteSearch?: (body: Record<string, unknown>) => void) {
  const remote = createFakeRemotePipeline({ token: TOKEN, corpus });
  fakes.push(remote);
  const rewriting = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await remote.fetch(input, init);
    const url = String(input instanceof Request ? input.url : input);
    if (!rewriteSearch || !url.endsWith("/search")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    rewriteSearch(body);
    return new Response(JSON.stringify(body), {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return new RemotePipelineAdapter({ token: TOKEN, fetch: rewriting });
}

const opts = { topK: 5, threshold: 0.5, includeRejected: true };

describe("TC-RMT-065 health budgets are held to the inspector's budget limit", () => {
  it("clamps a max_budget above the limit, and runs at the default validate", async () => {
    const adapter = serve(withBudgets({ maxBudget: 50_000 }));
    await adapter.connect(config);
    const capabilities = adapter.capabilities();
    expect(capabilities.budget).toEqual({ unit: "tokens", default: 600, min: 100, max: CAP });
    expect(AdapterCapabilitiesSchema.safeParse(capabilities).success).toBe(true);

    const resolved = resolveQueryRequest(
      { query: FLATS, adapterId: "jalingo" },
      { model: "claude-sonnet-5-5", maxTokens: 1024 },
    );
    const payload = await runInspection(
      {
        getAdapter: async () => adapter,
        claude: { generate: () => Promise.reject(new Error("a skipped run must not generate")) },
      },
      { query: FLATS, ...resolved },
    );
    const parsed = InspectionPayloadSchema.safeParse(payload);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(payload.metadata.pipeline?.budget.max).toBe(CAP);

    const error = await adapter
      .search(FLATS, { ...opts, budgetTokens: CAP + 50 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(`between 100 and ${CAP}`);
  });

  it.each([
    ["default_budget", { defaultBudget: 40_000, maxBudget: 50_000 }],
    ["min_budget", { minBudget: 40_000, defaultBudget: 40_000, maxBudget: 50_000 }],
  ] as const)("refuses a %s above the limit at connect", async (field, pack) => {
    const error = await serve(withBudgets(pack))
      .connect(config)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ code: "ADAPTER_CONNECT_FAILED" });
    expect((error as Error).message).toContain(field);
    expect((error as Error).message).toContain(String(CAP));
  });
});

describe("TC-RMT-066 a search response's budget_tokens outside 1 to the limit fails at the profile", () => {
  it.each([0, CAP + 1, 1.5])("budget_tokens %d", async (value) => {
    const adapter = serve(SEEDED_CORPUS, (body) => {
      body.budget_tokens = value;
    });
    await adapter.connect(config);
    const error = await adapter.search(FLATS, opts).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ code: "RETRIEVAL_FAILED" });
    expect((error as Error).message).toContain("budget_tokens");
    expect((error as Error).message).toContain(`1 to ${CAP}`);
  });
});
