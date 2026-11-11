import { AppError } from "@rpi/shared";
import type { MiddlewareHandler } from "hono";
import type { Config } from "./config";

export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;

/** The hostname of a Host header value, without port or IPv6 brackets, lowercased. */
export function hostnameOf(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
  const colon = value.lastIndexOf(":");
  return colon === -1 ? value : value.slice(0, colon);
}

/**
 * Rejects requests whose Host header names anything but loopback, the bind host or
 * `allowedHosts`. A malicious page that rebinds its own domain to 127.0.0.1 still sends its
 * domain as the Host, so it cannot read responses from the inspector (ARCHITECTURE §12.2).
 */
export function hostAllowlist({
  host,
  allowedHosts,
}: Pick<Config, "host" | "allowedHosts">): MiddlewareHandler {
  const allowed = new Set<string>([...LOOPBACK_HOSTS, ...[host, ...allowedHosts].map(hostnameOf)]);
  // A wildcard bind address is not a name a browser would send.
  allowed.delete("0.0.0.0");
  allowed.delete("::");
  return async (c, next) => {
    const header = c.req.header("host") ?? new URL(c.req.url).host;
    const name = hostnameOf(header);
    if (!allowed.has(name)) {
      throw new AppError("HOST_NOT_ALLOWED", `Host "${name}" is not allowed`, {
        hint: "Open the inspector at http://localhost or 127.0.0.1, or add the name to allowedHosts (RPI_ALLOWED_HOSTS).",
      });
    }
    await next();
  };
}
