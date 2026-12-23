// Regenerates fixtures/payloads/remote-*.json: inspection payloads of the seeded remote pipeline,
// produced by the real adapter and pipeline against the fake (TD-REMOTE-CORPUS). The web and shared
// tests read them, so the views are tested on what the server really sends.
// Usage: pnpm fixtures:payloads
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { RemotePipelineAdapter, runInspection } from "../packages/core/src";
import { resolveQueryRequest } from "../packages/shared/src";
import type { InspectionPayload } from "../packages/shared/src";
import {
  createFakeRemotePipeline,
  keywordOnlyRemoteCorpus,
  maliciousRemoteCorpus,
  SYNTHETIC_QUERY,
  syntheticRemoteCorpus,
} from "../packages/testing/src";
import type { SeededCorpus } from "../packages/testing/src";

const TOKEN = "seeded-fixture-token-0123456789";
const MODEL = "claude-sonnet-5-5";
/** The server's default (config maxTokens). */
const MAX_TOKENS = 1024;

/** File name → query, budget and, when not the seeded corpus, the corpus to serve. */
export const REMOTE_PAYLOADS: Record<
  string,
  { query: string; budgetTokens?: number; corpus?: () => SeededCorpus }
> = {
  "remote-flats-600": { query: "What exposure time should I use for flat fields?" },
  "remote-flats-1200": {
    query: "What exposure time should I use for flat fields?",
    budgetTokens: 1200,
  },
  "remote-wind-600": { query: "What is the dome's wind limit?" },
  "remote-duty-600": { query: "Who is the duty astronomer and how do I reach them?" },
  "remote-dewar-600": { query: "How do I fill the camera dewar with liquid nitrogen?" },
  "remote-public-600": { query: "When are the public observing nights?" },
  // One malicious chunk packed, one dropped by the budget.
  "remote-malicious-200": {
    query: "When are the public observing nights?",
    budgetTokens: 200,
    corpus: maliciousRemoteCorpus,
  },
  // Forty fused candidates, for the slider's frame budget (TC-HYB-029).
  "remote-synthetic-40": {
    query: SYNTHETIC_QUERY,
    budgetTokens: 1500,
    corpus: () => syntheticRemoteCorpus(40),
  },
  // A keyword-only build: the vector stage is declared with limit 0 (TC-RMT-064, TC-HYB-032).
  "remote-keyword-only-600": {
    query: "What is the dome's wind limit?",
    corpus: keywordOnlyRemoteCorpus,
  },
};

export async function buildRemotePayloads(): Promise<Record<string, InspectionPayload>> {
  const connect = async (corpus?: SeededCorpus) => {
    const remote = createFakeRemotePipeline({ token: TOKEN, ...(corpus ? { corpus } : {}) });
    const adapter = new RemotePipelineAdapter({ token: TOKEN, fetch: remote.fetch });
    await adapter.connect({
      id: "remote-sample",
      kind: "remote-pipeline",
      options: {
        url: "https://remote-sample.invalid",
        profile: "jalingo-v1",
        tokenEnv: "RPI_TEST_MODE_REMOTE_TOKEN",
      },
    });
    return adapter;
  };
  const seeded = await connect();
  const out: Record<string, InspectionPayload> = {};
  let tick = 0;
  for (const [name, { query, budgetTokens, corpus }] of Object.entries(REMOTE_PAYLOADS)) {
    tick += 1;
    const adapter = corpus ? await connect(corpus()) : seeded;
    const resolved = resolveQueryRequest(
      {
        query,
        adapterId: "remote-sample",
        ...(budgetTokens !== undefined ? { budgetTokens } : {}),
      },
      { model: MODEL, maxTokens: MAX_TOKENS },
    );
    out[name] = await runInspection(
      {
        getAdapter: async () => adapter,
        claude: {
          generate: () => Promise.reject(new Error("a skipped run must not generate")),
        },
        clock: () => 0,
        newId: () => `00000000-0000-4000-8000-${String(tick).padStart(12, "0")}`,
        now: () => new Date(Date.UTC(2027, 0, 4, 9, 30, tick)),
      },
      { query, ...resolved },
    );
  }
  return out;
}

export const payloadPath = (name: string) => join("fixtures", "payloads", `${name}.json`);
export const serialise = (payload: InspectionPayload) => `${JSON.stringify(payload, null, 2)}\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const payloads = await buildRemotePayloads();
  for (const [name, payload] of Object.entries(payloads)) {
    writeFileSync(payloadPath(name), serialise(payload));
  }
  console.log(`wrote ${Object.keys(payloads).length} payloads to fixtures/payloads/`);
}
