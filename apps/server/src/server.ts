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
  /** Inspector version, for the User-Agent of outbound calls. */
  version?: string;
}

export async function startServer(
  config: Config,
  { logger, webRoot, version, warn = (message) => console.warn(`⚠ ${message}`) }: StartOptions = {},
): Promise<ServerType> {
  const bindWarning = checkBindAddress(config);
  if (bindWarning) warn(bindWarning);
  const runtime = createRuntime(
    config,
    logger ? (message) => logger.warn(message) : undefined,
    version ? { version } : {},
  );
  const app = createApp({
    config,
    ...runtime,
    ...(logger ? { logger } : {}),
    ...(webRoot ? { webRoot } : {}),
    ...(version ? { version } : {}),
  });
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
      resolve(server),
    );
    // Listen failures are configuration problems: report them in one line, not a stack trace.
    server.once("error", (error: NodeJS.ErrnoException) => {
      const where = `Port ${config.port} on ${config.host}`;
      if (error.code === "EADDRINUSE") {
        reject(
          new ConfigError(
            `${where} is already in use. Stop the other process or choose another port with --port.`,
          ),
        );
      } else if (error.code === "EACCES") {
        reject(
          new ConfigError(
            `${where} needs elevated permissions. Choose a port above 1023 with --port.`,
          ),
        );
      } else if (error.code === "EADDRNOTAVAIL") {
        reject(new ConfigError(`Cannot bind to ${config.host}: no such address on this machine.`));
      } else reject(error);
    });
  });
}
