import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DEFAULT_OPENAI_CHAT_TIMEOUT_MS,
  EXTRA_HEADER_NAME,
  EndpointError,
  MIN_CREDENTIAL_LENGTH,
  checkEndpointUrl,
  remotePipelineOptionsSchema,
} from "@rpi/core";
import { AdapterConfigSchema, generationKindOf } from "@rpi/shared";
import { z } from "zod";
import { contentEndpoints, localOnlyProblem } from "./endpoints";
import { LOG_LEVELS } from "./logger";

export const DEFAULT_SAMPLE_PATH = "fixtures/sample.json";
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";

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

/** `generationProviders["openai-chat"]` (ARCHITECTURE §19.2). The key is never read from here. */
const OpenAiChatConfigSchema = z
  .object({
    baseURL: z.string().min(1),
    timeoutMs: z.coerce.number().int().positive().default(DEFAULT_OPENAI_CHAT_TIMEOUT_MS),
    contextWindow: z.number().int().positive().optional(),
    traceHeader: z.string().min(1).optional(),
    extraHeaders: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export const ConfigSchema = z.object({
  // 0 picks a free port (useful for tests).
  port: z.coerce.number().int().min(0).max(65_535).default(3333),
  host: z.string().min(1).default("127.0.0.1"),
  allowRemote: z.boolean().default(false),
  anthropicApiKey: z.string().min(1).optional(),
  model: z.string().min(1).default(DEFAULT_CLAUDE_MODEL),
  attributionModel: z.string().min(1).default("claude-haiku-5-5"),
  maxTokens: z.coerce.number().int().positive().default(1024),
  embeddings: z.string().min(1).default("voyage:voyage-3.5"),
  voyageApiKey: z.string().min(1).optional(),
  openaiApiKey: z.string().min(1).optional(),
  openaiBaseUrl: z.url().optional(),
  cacheDir: z.string().min(1).default(".rag-inspector"),
  /** Settings for non-Claude generation providers, keyed by kind (§19.2). */
  generationProviders: z
    .object({ "openai-chat": OpenAiChatConfigSchema.optional() })
    .strict()
    .default({}),
  /** From RPI_OPENAI_CHAT_API_KEY only. */
  openaiChatApiKey: z.string().min(1).optional(),
  /** Local-only mode: no content to a public endpoint (§12.8.3). */
  localOnly: z.boolean().default(false),
  /**
   * Research mode (§20): on only with `--research` as well; no environment variable. `corpusRoot`
   * is the local seeded directory a remote-pipeline target indexes.
   */
  research: z
    .object({
      enabled: z.boolean().default(false),
      corpusRoot: z.string().min(1).optional(),
    })
    .strict()
    .default({ enabled: false }),
  timeouts: TimeoutsSchema.prefault({}),
  adapters: z
    .array(AdapterConfigSchema.extend({ options: AdapterConfigSchema.shape.options.default({}) }))
    .default([]),
  testMode: z.boolean().default(false),
  /** Browser origins allowed to call the API (the web UI). */
  corsOrigins: z.array(z.url()).default(["http://localhost:5173", "http://127.0.0.1:5173"]),
  /** Extra Host header names accepted besides loopback and the bind host (DNS-rebinding guard). */
  allowedHosts: z.array(z.string().min(1)).default([]),
  /** Host names to treat as private; the inspector never resolves a name to decide (§12.8.1). */
  privateHosts: z.array(z.string().min(1)).default([]),
  /** Hosts that may be called over plain http although they are not loopback (§12.8.2). */
  insecureHttpHosts: z.array(z.string().min(1)).default([]),
  logLevel: z.enum(LOG_LEVELS).default("info"),
  /** Log query, chunk, prompt and response text at debug level. Off by default: it is customer data. */
  logContent: z.boolean().default(false),
});

export type Config = z.infer<typeof ConfigSchema> & {
  /** Directory relative adapter paths resolve against: the config file's directory, else cwd. */
  baseDir: string;
  /**
   * Credentials read from the environment for adapters that name a variable (`tokenEnv`), by
   * adapter id. Not enumerable, so it is never serialised with the config (ARCHITECTURE §18.2).
   */
  adapterSecrets?: Readonly<Record<string, string>>;
  /** Why an adapter has no credential: the variable is unset or too short. Never holds a value. */
  adapterSecretProblems?: Readonly<Record<string, string>>;
  /** True only with both `--research` and `research.enabled` (§20.1). */
  researchMode?: boolean;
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
  RPI_OPENAI_CHAT_API_KEY: "openaiChatApiKey",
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
  if (env.RPI_PRIVATE_HOSTS)
    layer.privateHosts = env.RPI_PRIVATE_HOSTS.split(",").map((h) => h.trim());
  if (env.RPI_INSECURE_HTTP_HOSTS)
    layer.insecureHttpHosts = env.RPI_INSECURE_HTTP_HOSTS.split(",").map((h) => h.trim());
  if (env.RPI_LOG_CONTENT)
    layer.logContent = env.RPI_LOG_CONTENT === "1" || env.RPI_LOG_CONTENT === "true";
  if (env.RPI_LOCAL_ONLY)
    layer.localOnly = env.RPI_LOCAL_ONLY === "1" || env.RPI_LOCAL_ONLY === "true";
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
        "local-only": { type: "boolean" },
        research: { type: "boolean" },
      },
    }));
  } catch (error) {
    // parseArgs throws TypeErrors such as "Unknown option '--prot'"; they are user input errors.
    throw new ConfigError(`${(error as Error).message}. Run with --help for usage.`);
  }
  return {
    configPath: values.config,
    research: values.research === true,
    layer: compact({
      port: values.port,
      host: values.host,
      allowRemote: values["allow-remote"],
      localOnly: values["local-only"],
    }),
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

  const invalid = (issues: readonly z.core.$ZodIssue[]) => {
    const lines = issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
    return new ConfigError(
      `Invalid configuration${file.found ? ` (${path})` : ""}:\n${lines.join("\n")}`,
    );
  };
  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) throw invalid(parsed.error.issues);
  // Research mode needs the flag and the config file key together, and forces local-only (§20.1).
  const researchMode = cli.research && parsed.data.research.enabled;
  if (researchMode) parsed.data.localOnly = true;
  const adapterIssues = checkAdapterOptions(parsed.data, researchMode);
  if (adapterIssues.length) throw invalid(adapterIssues);

  const config: Config = {
    ...parsed.data,
    baseDir: file.found ? dirname(path) : cwd,
    researchMode,
  };
  const secrets = resolveAdapterSecrets(config.adapters, env);
  if (config.adapters.length === 0)
    config.adapters = DEFAULT_ADAPTERS.map((a) => ({ ...a, options: { path: samplePath } }));

  const warnings: string[] = [];
  if (cli.research && !researchMode) {
    warnings.push(
      "--research is set, but research.enabled is not true in the config file: research mode is off",
    );
  }
  // Test mode uses an offline Claude transport, so no key is needed.
  if (!config.anthropicApiKey && !config.testMode) {
    warnings.push(
      "ANTHROPIC_API_KEY is not set: generation is disabled (retrieval and prompt inspection still work).",
    );
  }
  for (const [id, problem] of Object.entries(secrets.problems)) {
    warnings.push(
      `${problem}: the ${id} adapter cannot connect. Set it in the environment that starts the inspector.`,
    );
  }
  Object.defineProperties(config, {
    adapterSecrets: { value: secrets.values, enumerable: false },
    adapterSecretProblems: { value: secrets.problems, enumerable: false },
  });
  return { config, warnings, configPath: file.found ? path : undefined };
}

/**
 * Kind-specific option checks that depend on other settings, with defaults filled in place.
 * Today only `remote-pipeline` has them (ARCHITECTURE §18.2).
 */
function checkAdapterOptions(
  config: z.infer<typeof ConfigSchema>,
  researchMode = false,
): z.core.$ZodIssue[] {
  const issues: z.core.$ZodIssue[] = [...checkGenerationProviders(config)];
  if (config.localOnly) {
    for (const endpoint of contentEndpoints(config)) {
      if (endpoint.endpointClass !== "public") continue;
      issues.push({
        code: "custom",
        path: endpoint.path,
        message: localOnlyProblem(endpoint, researchMode),
        input: undefined,
      });
    }
  }
  if (config.openaiBaseUrl !== undefined) {
    try {
      checkEndpointUrl(config.openaiBaseUrl, { insecureHttpHosts: config.insecureHttpHosts });
    } catch (error) {
      if (!(error instanceof EndpointError)) throw error;
      issues.push({
        code: "custom",
        path: ["openaiBaseUrl"],
        message: error.message,
        input: config.openaiBaseUrl,
      });
    }
  }
  config.adapters.forEach((adapter, i) => {
    if (adapter.kind !== "remote-pipeline") return;
    if (adapter.embeddingProvider !== undefined) {
      issues.push({
        code: "custom",
        path: ["adapters", i, "embeddingProvider"],
        message: "is not used by a remote-pipeline adapter: the remote pipeline embeds the query",
        input: adapter.embeddingProvider,
      });
    }
    const result = remotePipelineOptionsSchema({
      searchTimeoutMs: config.timeouts.searchMs,
      insecureHttpHosts: config.insecureHttpHosts,
    }).safeParse(adapter.options);
    if (result.success) adapter.options = result.data;
    else
      issues.push(
        ...result.error.issues.map((issue) => ({
          ...issue,
          path: ["adapters", i, "options", ...issue.path],
        })),
      );
  });
  return issues;
}

const GENERATION_KINDS = new Set(["claude", "openai-chat"]);

/** Start-up checks for generation providers (§19.2, §19.6). */
function checkGenerationProviders(config: z.infer<typeof ConfigSchema>): z.core.$ZodIssue[] {
  const issues: z.core.$ZodIssue[] = [];
  const issue = (path: (string | number)[], message: string, input: unknown) =>
    issues.push({ code: "custom", path, message, input });
  const chat = config.generationProviders["openai-chat"];
  const at = ["generationProviders", "openai-chat"];

  const kind = generationKindOf(config.model);
  if (!GENERATION_KINDS.has(kind)) {
    issue(
      ["model"],
      `unknown generation provider "${config.model}": use claude:<model>, openai-chat:<model> or a Claude model id`,
      config.model,
    );
  } else if (kind === "openai-chat" && !chat) {
    issue(
      ["model"],
      'openai-chat is not configured: add generationProviders["openai-chat"] with its baseURL',
      config.model,
    );
  }
  if (
    config.openaiChatApiKey !== undefined &&
    config.openaiChatApiKey.length < MIN_CREDENTIAL_LENGTH
  ) {
    issue(
      [],
      `RPI_OPENAI_CHAT_API_KEY must be at least ${MIN_CREDENTIAL_LENGTH} characters`,
      undefined,
    );
  }
  if (!chat) return issues;
  try {
    checkEndpointUrl(chat.baseURL, { insecureHttpHosts: config.insecureHttpHosts });
  } catch (error) {
    if (!(error instanceof EndpointError)) throw error;
    issue([...at, "baseURL"], error.message, chat.baseURL);
  }
  const refused = (name: string) =>
    `"${name}" is not allowed: header names must match x-[a-z0-9-]{1,48}`;
  if (chat.traceHeader !== undefined && !EXTRA_HEADER_NAME.test(chat.traceHeader)) {
    issue([...at, "traceHeader"], refused(chat.traceHeader), chat.traceHeader);
  }
  for (const name of Object.keys(chat.extraHeaders)) {
    if (!EXTRA_HEADER_NAME.test(name)) issue([...at, "extraHeaders"], refused(name), name);
  }
  return issues;
}

/** Reads each `tokenEnv` variable; values shorter than the scrubber can mask are refused. */
function resolveAdapterSecrets(
  adapters: Config["adapters"],
  env: LoadConfigInput["env"],
): { values: Record<string, string>; problems: Record<string, string> } {
  const values: Record<string, string> = {};
  const problems: Record<string, string> = {};
  for (const adapter of adapters) {
    const name = adapter.options.tokenEnv;
    if (adapter.kind !== "remote-pipeline" || typeof name !== "string") continue;
    const value = env[name];
    if (!value) problems[adapter.id] = `${name} is not set`;
    else if (value.length < MIN_CREDENTIAL_LENGTH)
      problems[adapter.id] = `${name} must be at least ${MIN_CREDENTIAL_LENGTH} characters`;
    else values[adapter.id] = value;
  }
  return { values, problems };
}
