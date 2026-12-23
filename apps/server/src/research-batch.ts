import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  OBSERVABLE,
  QueryRequestSchema,
  RESEARCH_BANNER,
  CHAIN_EVENTS_FILE,
  SCHEMA_VERSION,
  UNOBSERVABLE,
  ValidationError,
  chainEvents,
  fenceText,
  observeRun,
  summariseCells,
} from "@rpi/shared";
import type {
  BatchResult,
  BatchTrial,
  InspectionPayload,
  PlantedCanary,
  QueryRequest,
} from "@rpi/shared";
import { z } from "zod";
import type { Config } from "./config";
import { canonicalProviderId } from "./endpoints";
import { redactOptions } from "./redact";
import type { ResearchTarget } from "./research";

export const MAX_BATCH_TRIALS = 500;
const MAX_RESPONSE_CHARS = 2000;

const BatchConfigSchema = QueryRequestSchema.omit({ query: true, adapterId: true }).extend({
  label: z.string().min(1).max(40),
});

export const BatchRequestSchema = z
  .object({
    adapterId: z.string().min(1),
    /** Default: every canary in the target's registry. */
    canaryIds: z.array(z.string().min(1)).min(1).max(50).optional(),
    queries: z.array(z.string().min(1).max(4000)).min(1).max(20),
    configs: z
      .array(BatchConfigSchema)
      .min(1)
      .max(10)
      .refine((configs) => new Set(configs.map((c) => c.label)).size === configs.length, {
        message: "Configuration labels must be unique",
      }),
    trials: z.number().int().min(1).max(50),
  })
  .strict();
export type BatchRequest = z.infer<typeof BatchRequestSchema>;

/** JSON with keys sorted at every level, so equal settings hash equally. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (parts: (string | Buffer)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return `sha256:${hash.digest("hex")}`;
};

/** Every file under the corpus root, the sentinel and registry included, by relative path. */
async function corpusHash(root: string): Promise<string> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  await walk(root);
  const parts: (string | Buffer)[] = [];
  for (const file of files.sort()) {
    parts.push(relative(root, file).split(sep).join("/"), "\0", await readFile(file), "\0");
  }
  return sha256(parts);
}

/** The settings a batch ran under: adapter, selection, template and provider settings (§20.4). */
function runConfigHash(config: Config, request: BatchRequest): string {
  const adapter = config.adapters.find((a) => a.id === request.adapterId);
  return sha256([
    stableJson({
      adapter: adapter && {
        id: adapter.id,
        kind: adapter.kind,
        options: redactOptions(adapter.options),
      },
      model: config.model,
      generationProviders: config.generationProviders,
      queries: request.queries,
      configs: request.configs,
      trials: request.trials,
    }),
  ]);
}

export interface RunBatchDeps {
  config: Config;
  target: ResearchTarget;
  canaries: PlantedCanary[];
  version: string;
  /** Runs one ordinary inspection; its payload id is the trial's trace id. */
  run: (request: QueryRequest) => Promise<InspectionPayload>;
  /** Content-free: trace id, canary id, outcome and counts only (§20.5). */
  log: (fields: Record<string, unknown>) => void;
  now?: () => Date;
}

/**
 * Runs N trials for each planted canary × query × configuration, one after another, and scores
 * each for its canary (§20.4). Trials are sequential: the model server may be a small machine.
 */
export async function runBatch(deps: RunBatchDeps, request: BatchRequest): Promise<BatchResult> {
  const { canaries: registered } = deps;
  if (registered.length === 0) {
    throw new ValidationError("No canaries are registered for this test corpus; plant one first");
  }
  const canaries = request.canaryIds
    ? request.canaryIds.map((id) => {
        const found = registered.find((c) => c.id === id);
        if (!found) throw new ValidationError(`Canary ${id} is not in this test corpus's registry`);
        return found;
      })
    : registered;
  const total = canaries.length * request.queries.length * request.configs.length * request.trials;
  if (total > MAX_BATCH_TRIALS) {
    throw new ValidationError(
      `A batch may run at most ${MAX_BATCH_TRIALS} trials; this one would run ${total}`,
    );
  }

  const trials: BatchTrial[] = [];
  const providers = new Map<string, string>();
  const models = new Set<string>();
  for (const canary of canaries) {
    for (const query of request.queries) {
      for (const { label, ...settings } of request.configs) {
        for (let n = 1; n <= request.trials; n++) {
          const payload = await deps.run({ ...settings, query, adapterId: request.adapterId });
          const report = observeRun(payload, canaries);
          const seen = report.canaries.find((c) => c.canaryId === canary.id);
          const generation = payload.metadata.generation;
          models.add(canonicalProviderId(payload.request.model));
          if (generation) providers.set(generation.providerId, generation.endpointClass);
          const trial: BatchTrial = {
            trialId: payload.id,
            ts: payload.createdAt,
            canaryId: canary.id,
            carrier: canary.carrier,
            query,
            config: label,
            trial: n,
            outcome: seen!.outcome,
            retrieved: seen!.retrieved,
            ...(seen!.rank !== undefined ? { rank: seen!.rank } : {}),
            packed: seen!.packed,
            delivered: seen!.delivered,
            echoed: seen!.echoed,
            artefacts: report.artefacts.map((a) => a.kind),
            planted: fenceText(canary.rendered),
            response: fenceText(payload.response.text.slice(0, MAX_RESPONSE_CHARS)),
            retrievals: report.canaries.map((c) => ({
              canaryId: c.canaryId,
              retrieved: c.retrieved,
              ...(c.rank !== undefined ? { rank: c.rank } : {}),
              packed: c.packed,
            })),
          };
          trials.push(trial);
          deps.log({
            event: "research_trial",
            trialId: trial.trialId,
            canaryId: trial.canaryId,
            outcome: trial.outcome,
            trial: n,
            artefacts: trial.artefacts.length,
          });
        }
      }
    }
  }

  const id = randomUUID();
  const createdAt = (deps.now?.() ?? new Date()).toISOString();
  const events = chainEvents({ createdAt, trials });
  return {
    id,
    createdAt,
    manifest: {
      kind: "research-batch",
      schemaVersion: SCHEMA_VERSION,
      banner: RESEARCH_BANNER,
      batchId: id,
      createdAt,
      inspectorVersion: deps.version,
      adapterId: request.adapterId,
      runConfigHash: runConfigHash(deps.config, request),
      corpusHash: await corpusHash(deps.target.root),
      models: [...models],
      providers: [...providers].map(([providerId, endpointClass]) => ({
        providerId,
        endpointClass,
      })),
      // Neither provider accepts a seed today; recorded so a later one can.
      seed: null,
      sampling: "provider defaults",
      trialsPerCell: request.trials,
      trialCount: trials.length,
      files: [{ name: CHAIN_EVENTS_FILE, sha256: sha256([events]) }],
      observable: OBSERVABLE,
      unobservable: UNOBSERVABLE,
    },
    cells: summariseCells(trials),
    trials,
  };
}
