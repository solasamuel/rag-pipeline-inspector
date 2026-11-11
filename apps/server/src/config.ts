import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AdapterConfigSchema } from "@rpi/shared";
import { z } from "zod";
import { LOG_LEVELS } from "./logger";

export const DEFAULT_SAMPLE_PATH = "fixtures/sample.json";

export const DEFAULT_ADAPTERS = [
  {
    id: "sample",
    kind: "in-memory" as const,
    options: { path: DEFAULT_SAMPLE_PATH },
    // The bundled sample was embedded with the offline fake provider.
    embeddingProvider: "fake:256",
  },
];

const TimeoutsSchema = z.object({
  searchMs: z.coerce.number().int().positive().default(15_000),
  generationMs: z.coerce.number().int().positive().default(120_000),
  attributionMs: z.coerce.number().int().positive().default(60_000),
});

export const ConfigSchema = z.object({
  // 0 picks a free port (useful for tests).
  port: z.coerce.number().int().min(0).max(65_535).default(3333),
  host: z.string().min(1).default("127.0.0.1"),
  allowRemote: z.boolean().default(false),
  anthropicApiKey: z.string().min(1).optional(),
  model: z.string().min(1).default("claude-sonnet-5-5"),
  attributionModel: z.string().min(1).default("claude-haiku-5-5"),
  maxTokens: z.coerce.number().int().positive().default(1024),
  embeddings: z.string().min(1).default("voyage:voyage-3.5"),
  voyageApiKey: z.string().min(1).optional(),
  openaiApiKey: z.string().min(1).optional(),
  openaiBaseUrl: z.url().optional(),
  cacheDir: z.string().min(1).default(".rag-inspector"),
  timeouts: TimeoutsSchema.prefault({}),
  adapters: z
    .array(AdapterConfigSchema.extend({ options: AdapterConfigSchema.shape.options.default({}) }))
    .default([]),
  testMode: z.boolean().default(false),
  /** Browser origins allowed to call the API (the web UI). */
  corsOrigins: z.array(z.url()).default(["http://localhost:5173", "http://127.0.0.1:5173"]),
  /** Extra Host header names accepted besides loopback and the bind host (DNS-rebinding guard). */
  allowedHosts: z.array(z.string().min(1)).default([]),
  logLevel: z.enum(LOG_LEVELS).default("info"),
  /** Log query, chunk, prompt and response text at debug level. Off by default: it is customer data. */
  logContent: z.boolean().default(false),
});

export type Config = z.infer<typeof ConfigSchema> & {
  /** Directory relative adapter paths resolve against: the config file's directory, else cwd. */
  baseDir: string;
};

export class ConfigError extends Error {
  override name = "ConfigError";
}

export interface LoadConfigInput {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  /** Returns file contents, or undefined when the file does not exist. */
  readFile?: (path: string) => string | undefined;
  /** The zero-config sample store; the packaged CLI ships its own copy. */
  samplePath?: string;
}

export interface LoadedConfig {
  config: Config;
  warnings: string[];
  configPath: string | undefined;
}

const defaultReadFile = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8") : undefined;

const ENV_KEYS: Record<string, string> = {
  RPI_PORT: "port",
  RPI_HOST: "host",
  ANTHROPIC_API_KEY: "anthropicApiKey",
  RPI_MODEL: "model",
  RPI_ATTRIBUTION_MODEL: "attributionModel",
  RPI_MAX_TOKENS: "maxTokens",
  RPI_EMBEDDINGS: "embeddings",
  VOYAGE_API_KEY: "voyageApiKey",
  OPENAI_API_KEY: "openaiApiKey",
  OPENAI_BASE_URL: "openaiBaseUrl",
  RPI_CACHE_DIR: "cacheDir",
  LOG_LEVEL: "logLevel",
};

const ENV_TIMEOUTS: Record<string, string> = {
  RPI_SEARCH_TIMEOUT_MS: "searchMs",
  RPI_GENERATION_TIMEOUT_MS: "generationMs",
  RPI_ATTRIBUTION_TIMEOUT_MS: "attributionMs",
};

const compact = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

function envLayer(env: LoadConfigInput["env"]) {
  const layer: Record<string, unknown> = {};
  for (const [envKey, key] of Object.entries(ENV_KEYS)) layer[key] = env[envKey];
  const timeouts = compact(
    Object.fromEntries(Object.entries(ENV_TIMEOUTS).map(([e, k]) => [k, env[e]])),
  );
  if (Object.keys(timeouts).length) layer.timeouts = timeouts;
  if (env.RPI_CORS_ORIGINS)
    layer.corsOrigins = env.RPI_CORS_ORIGINS.split(",").map((o) => o.trim());
  if (env.RPI_ALLOWED_HOSTS)
    layer.allowedHosts = env.RPI_ALLOWED_HOSTS.split(",").map((h) => h.trim());
  if (env.RPI_LOG_CONTENT)
    layer.logContent = env.RPI_LOG_CONTENT === "1" || env.RPI_LOG_CONTENT === "true";
  if (env.RPI_TEST_MODE) layer.testMode = env.RPI_TEST_MODE === "1" || env.RPI_TEST_MODE === "true";
  return compact(layer);
}

function cliLayer(argv: string[]) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        port: { type: "string" },
        host: { type: "string" },
        config: { type: "string" },
        "allow-remote": { type: "boolean" },
      },
    }));
  } catch (error) {
    // parseArgs throws TypeErrors such as "Unknown option '--prot'"; they are user input errors.
    throw new ConfigError(`${(error as Error).message}. Run with --help for usage.`);
  }
  return {
    configPath: values.config,
    layer: compact({ port: values.port, host: values.host, allowRemote: values["allow-remote"] }),
  };
}

function fileLayer(path: string, explicit: boolean, readFile: (p: string) => string | undefined) {
  const text = readFile(path);
  if (text === undefined) {
    if (explicit) throw new ConfigError(`Config file not found: ${path}`);
    return { layer: {}, found: false };
  }
  try {
    return { layer: JSON.parse(text) as Record<string, unknown>, found: true };
  } catch (error) {
    throw new ConfigError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
}

/** Precedence: CLI flags → env vars → config file → defaults. */
export function loadConfig({
  argv,
  env,
  cwd,
  readFile = defaultReadFile,
  samplePath = DEFAULT_SAMPLE_PATH,
}: LoadConfigInput): LoadedConfig {
  const cli = cliLayer(argv);
  const explicitPath = cli.configPath ?? env.RPI_CONFIG;
  const path = explicitPath
    ? isAbsolute(explicitPath)
      ? explicitPath
      : resolve(cwd, explicitPath)
    : resolve(cwd, "rag-inspector.config.json");
  const file = fileLayer(path, explicitPath !== undefined, readFile);
  const fromEnv = envLayer(env);

  const merged = {
    ...file.layer,
    ...fromEnv,
    ...cli.layer,
    timeouts: {
      ...(file.layer.timeouts as Record<string, unknown> | undefined),
      ...(fromEnv.timeouts as Record<string, unknown> | undefined),
    },
  };

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`,
    );
    throw new ConfigError(
      `Invalid configuration${file.found ? ` (${path})` : ""}:\n${lines.join("\n")}`,
    );
  }

  const config: Config = { ...parsed.data, baseDir: file.found ? dirname(path) : cwd };
  if (config.adapters.length === 0)
    config.adapters = DEFAULT_ADAPTERS.map((a) => ({ ...a, options: { path: samplePath } }));

  const warnings: string[] = [];
  // Test mode uses an offline Claude transport, so no key is needed.
  if (!config.anthropicApiKey && !config.testMode) {
    warnings.push(
      "ANTHROPIC_API_KEY is not set: generation is disabled (retrieval and prompt inspection still work).",
    );
  }
  return { config, warnings, configPath: file.found ? path : undefined };
}
