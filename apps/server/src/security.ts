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

/**
 * Refuses a request whose Origin is neither the server's own nor in `corsOrigins`. CORS only stops
 * a page reading the reply; without this a page on any site could still make the browser start a
 * run (ARCHITECTURE §12.2, D-25). Requests with no Origin (curl, the CLI) are unaffected.
 */
/** The origin a same-origin page would send: the request's scheme with the Host it named. */
function ownOrigin(url: string, host: string | undefined): string {
  const { protocol, origin } = new URL(url);
  if (host === undefined) return origin;
  try {
    return new URL(`${protocol}//${host}`).origin;
  } catch {
    return origin;
  }
}

export function originAllowlist({ corsOrigins }: Pick<Config, "corsOrigins">): MiddlewareHandler {
  const allowed = new Set(corsOrigins.map((o) => new URL(o).origin));
  return async (c, next) => {
    const origin = c.req.header("origin");
    if (
      origin !== undefined &&
      origin !== ownOrigin(c.req.url, c.req.header("host")) &&
      !allowed.has(origin)
    ) {
      throw new AppError("ORIGIN_NOT_ALLOWED", `Origin "${origin}" is not allowed`, {
        hint: "Open the inspector at its own address, or add the page's origin to corsOrigins (RPI_CORS_ORIGINS).",
      });
    }
    await next();
  };
}

export const isJsonContentType = (value: string | undefined): boolean =>
  value?.split(";")[0]!.trim().toLowerCase() === "application/json";

/** Whether the headers declare a request body: over HTTP/1.1 a body needs one of the two. */
const declaresBody = (headers: Headers): boolean =>
  Number(headers.get("content-length") ?? 0) > 0 || headers.has("transfer-encoding");

/**
 * True when a POST must be refused with 415: its body is not declared as JSON. A form or
 * `text/plain` POST is a "simple" cross-site request that a browser sends without a preflight.
 * A POST with no body and no type (connect) is let through.
 */
export function refusesContentType(headers: Headers): boolean {
  const type = headers.get("content-type") ?? undefined;
  return type === undefined ? declaresBody(headers) : !isJsonContentType(type);
}
