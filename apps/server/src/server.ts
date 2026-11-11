import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { createApp } from "./app";
import type { AppDeps } from "./app";
import { ConfigError } from "./config";
import type { Config } from "./config";
import { createRuntime } from "./runtime";

import { LOOPBACK_HOSTS } from "./security";

const LOOPBACK = new Set<string>(LOOPBACK_HOSTS);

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

export interface StartOptions {
  logger?: AppDeps["logger"];
  /** Receives the remote-bind warning; defaults to stderr. */
  warn?: (message: string) => void;
  webRoot?: string;
}

export async function startServer(
  config: Config,
  { logger, webRoot, warn = (message) => console.warn(`⚠ ${message}`) }: StartOptions = {},
): Promise<ServerType> {
  const bindWarning = checkBindAddress(config);
  if (bindWarning) warn(bindWarning);
  const runtime = createRuntime(config, logger ? (message) => logger.warn(message) : undefined);
  const app = createApp({
    config,
    ...runtime,
    ...(logger ? { logger } : {}),
    ...(webRoot ? { webRoot } : {}),
  });
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
      resolve(server),
    );
  });
}
