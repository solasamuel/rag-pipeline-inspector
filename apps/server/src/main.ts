import type { AddressInfo } from "node:net";
import type { ServerType } from "@hono/node-server";
import { RESEARCH_BANNER } from "@rpi/shared";
import { ConfigError, loadConfig } from "./config";
import { createLogger } from "./logger";
import { canonicalProviderId, contentEndpoints } from "./endpoints";
import { secretsOf } from "./redact";
import { startServer } from "./server";

export const USAGE = `Usage: rag-pipeline-inspector [options]

Inspect what a RAG pipeline retrieved, what prompt it built and what Claude answered.

Options:
  --port <n>        Port to listen on (default 3333, env RPI_PORT)
  --host <name>     Address to bind (default 127.0.0.1, env RPI_HOST)
  --config <path>   Config file (default ./rag-inspector.config.json, env RPI_CONFIG)
  --allow-remote    Allow binding to a non-loopback address. Anyone who can reach it
                    can query your vector stores.
  --local-only      Refuse every public endpoint: nothing is sent to a hosted API
                    (env RPI_LOCAL_ONLY)
  --research        Research mode, with research.enabled in the config file; forces
                    --local-only (no environment variable)
  --version         Print the version
  --help            Show this help

Environment:
  ANTHROPIC_API_KEY   Enables generation and attribution (retrieval works without it)
  VOYAGE_API_KEY      Query embeddings for stores built with Voyage
  OPENAI_API_KEY      Query embeddings for stores built with OpenAI
  RPI_TEST_MODE=1     Offline: fake embeddings and a canned Claude
  LOG_LEVEL           fatal|error|warn|info|debug|trace|silent (default info)

With no config file the bundled sample store is used, so a first run needs no keys.`;

export interface MainOptions {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  version: string;
  /** Built web UI served on the same port. */
  webRoot?: string;
  samplePath?: string;
  /** stdout: messages and JSON log lines. */
  out?: (line: string) => void;
  /** stderr: warnings and errors. */
  err?: (line: string) => void;
}

export interface MainResult {
  /** Set when the process should exit; absent while the server runs. */
  exitCode?: number;
  server?: ServerType;
}

/** The command-line entrypoint shared by `pnpm dev` and the packaged CLI. */
export async function main({
  argv,
  env,
  cwd,
  version,
  webRoot,
  samplePath,
  out = (line) => console.log(line),
  err = (line) => console.error(line),
}: MainOptions): Promise<MainResult> {
  // `pnpm dev -- --port 4000` passes the separator through; it is not a positional argument.
  if (argv[0] === "--") argv = argv.slice(1);
  if (argv.includes("--help") || argv.includes("-h")) {
    out(USAGE);
    return { exitCode: 0 };
  }
  if (argv.includes("--version")) {
    out(version);
    return { exitCode: 0 };
  }
  try {
    const { config, warnings, configPath } = loadConfig({
      argv,
      env,
      cwd,
      ...(samplePath ? { samplePath } : {}),
    });
    for (const warning of warnings) err(`⚠ ${warning}`);
    const logger = createLogger({
      level: config.logLevel,
      content: config.logContent,
      secrets: secretsOf(config),
      destination: { write: (line) => out(line.trimEnd()) },
    });
    const server = await startServer(config, {
      logger,
      version,
      warn: (message) => err(`⚠ ${message}`),
      ...(webRoot ? { webRoot } : {}),
    });
    const { address, port } = server.address() as AddressInfo;
    const host = address.includes(":") ? `[${address}]` : address;
    out(
      `RAG Pipeline Inspector ${webRoot ? "" : "API "}on http://${host}:${port}${configPath ? ` (config: ${configPath})` : ""}`,
    );
    out(
      `Adapters: ${config.adapters.map((a) => `${a.id} (${a.kind})`).join(", ")}${config.testMode ? " — TEST MODE" : ""}`,
    );
    if (config.localOnly) {
      const generation = contentEndpoints(config).find((e) => e.role === "generation");
      out(
        `Local-only mode is on: generation ${canonicalProviderId(config.model)} (${generation?.endpointClass ?? "public"}); nothing is sent to a public endpoint`,
      );
    }
    if (config.researchMode) out(`Research mode is on: ${RESEARCH_BANNER}`);
    return { server };
  } catch (error) {
    if (error instanceof ConfigError) {
      err(error.message);
      return { exitCode: 1 };
    }
    throw error;
  }
}
