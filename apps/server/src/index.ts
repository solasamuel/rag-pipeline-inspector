import type { AddressInfo } from "node:net";
import { ConfigError, loadConfig } from "./config";
import { createLogger } from "./logger";
import { secretsOf } from "./redact";
import { startServer } from "./server";

try {
  // pnpm sets INIT_CWD to where the command was run, so relative paths work from the repo root.
  const { config, warnings, configPath } = loadConfig({
    argv: process.argv.slice(2),
    env: process.env,
    cwd: process.env.INIT_CWD ?? process.cwd(),
  });
  for (const warning of warnings) console.warn(`⚠ ${warning}`);

  const logger = createLogger({
    level: config.logLevel,
    content: config.logContent,
    secrets: secretsOf(config),
  });
  const server = await startServer(config, { logger });
  const { address, port } = server.address() as AddressInfo;
  console.log(
    `RAG Pipeline Inspector API on http://${address}:${port}${configPath ? ` (config: ${configPath})` : ""}`,
  );
  console.log(
    `Adapters: ${config.adapters.map((a) => `${a.id} (${a.kind})`).join(", ")}${config.testMode ? " — TEST MODE" : ""}`,
  );
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
