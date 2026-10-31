import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { createApp } from "./app";
import type { AppDeps } from "./app";
import { ConfigError } from "./config";
import type { Config } from "./config";
import { createRuntime } from "./runtime";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

/** Refuses non-loopback binds unless explicitly allowed; returns a warning when allowed. */
export function checkBindAddress({
  host,
  allowRemote,
}: Pick<Config, "host" | "allowRemote">): string | undefined {
  if (LOOPBACK.has(host)) return undefined;
  if (!allowRemote) {
    throw new ConfigError(
      `Refusing to bind to ${host}: the inspector handles customer data and credentials. Pass --allow-remote to expose it.`,
    );
  }
  return `Warning: listening on ${host}. Anyone who can reach this address can query your vector stores.`;
}

export function startServer(config: Config, log?: AppDeps["log"]): Promise<ServerType> {
  checkBindAddress(config);
  const app = createApp({ config, ...createRuntime(config), ...(log ? { log } : {}) });
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
      resolve(server),
    );
  });
}
