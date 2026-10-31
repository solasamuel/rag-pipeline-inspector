import type { AddressInfo } from "node:net";
import { ConfigError, loadConfig } from "./config";
import { checkBindAddress, startServer } from "./server";

try {
  // pnpm sets INIT_CWD to where the command was run, so relative paths work from the repo root.
  const { config, warnings, configPath } = loadConfig({
    argv: process.argv.slice(2),
    env: process.env,
    cwd: process.env.INIT_CWD ?? process.cwd(),
  });
  const bindWarning = checkBindAddress(config);
  for (const warning of [...warnings, ...(bindWarning ? [bindWarning] : [])])
    console.warn(`⚠ ${warning}`);

  const server = await startServer(config, (entry) => console.log(JSON.stringify(entry)));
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
