import type { EndpointClass } from "@rpi/shared";

export type EndpointRule =
  "invalid" | "scheme" | "userinfo" | "query" | "fragment" | "link_local" | "insecure_http";

/** An operator-configured URL that breaks a rule of the outbound policy (ARCHITECTURE §12.8). */
export class EndpointError extends Error {
  override name = "EndpointError";
  constructor(
    readonly rule: EndpointRule,
    message: string,
  ) {
    super(message);
  }
}

type Literal = EndpointClass | "link_local";

function classifyIpv4(a: number, b: number): Literal {
  if (a === 127) return "loopback";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  // 100.64.0.0/10: carrier-grade NAT space, which Tailscale uses.
  if (a === 100 && b >= 64 && b <= 127) return "private";
  if (a === 169 && b === 254) return "link_local";
  return "public";
}

/** The eight 16-bit groups of an IPv6 literal as WHATWG URL prints it (no brackets). */
function ipv6Groups(text: string): number[] | undefined {
  const [head = "", tail] = text.split("::");
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 0) return undefined;
  const groups = [...left, ...Array<number>(Math.max(0, missing)).fill(0), ...right];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

function classifyIpv6(text: string): Literal {
  const groups = ipv6Groups(text);
  if (!groups) return "public";
  const [first = 0] = groups;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return "loopback";
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return classifyIpv4(groups[6]! >> 8, groups[6]! & 0xff);
  }
  if ((first & 0xfe00) === 0xfc00) return "private";
  if ((first & 0xffc0) === 0xfe80) return "link_local";
  return "public";
}

const normaliseHost = (host: string) => host.trim().toLowerCase().replace(/\.$/, "");

/** Lowercased host of a URL without brackets or a trailing dot. */
export function hostOf(url: URL): string {
  return normaliseHost(url.hostname.replace(/^\[|\]$/g, ""));
}

function classifyHost(url: URL, privateHosts: readonly string[]): Literal {
  const host = hostOf(url);
  let literal: Literal | undefined;
  if (url.hostname.startsWith("[")) literal = classifyIpv6(host);
  else if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a = 0, b = 0] = host.split(".").map(Number);
    literal = classifyIpv4(a, b);
  } else if (host === "localhost") literal = "loopback";
  if (literal && literal !== "public") return literal;
  return privateHosts.map(normaliseHost).includes(host) ? "private" : "public";
}

/**
 * Whether an endpoint is on this machine, on the operator's network, or anywhere else. Reads the
 * URL and nothing else: it never resolves a name, so a host name is private only when the
 * operator lists it in `privateHosts` (ARCHITECTURE §12.8.1). Link-local literals are refused as
 * destinations in every mode.
 */
export function classifyEndpoint(
  url: string | URL,
  privateHosts: readonly string[] = [],
): EndpointClass {
  const parsed = typeof url === "string" ? new URL(url) : url;
  const result = classifyHost(parsed, privateHosts);
  if (result === "link_local") {
    throw new EndpointError(
      "link_local",
      `${hostOf(parsed)} is a link-local address; link-local addresses are refused as destinations`,
    );
  }
  return result;
}

export interface CheckedEndpoint {
  url: URL;
  origin: string;
  /** Plain http to a host that is not loopback, allowed only because the operator listed it. */
  insecure: boolean;
}

/**
 * The start-up rules for a URL the operator configures (§12.8.2, §18.12): http or https only; no
 * userinfo, query or fragment; no link-local literal; https unless the host is loopback or listed
 * in `insecureHttpHosts`. A path prefix is allowed and kept. Messages never repeat userinfo.
 */
export function checkEndpointUrl(
  value: string,
  { insecureHttpHosts = [] }: { insecureHttpHosts?: readonly string[] } = {},
): CheckedEndpoint {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EndpointError("invalid", "is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new EndpointError("scheme", `must be an https: URL, not ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new EndpointError("userinfo", "must not contain a user name or password");
  }
  if (url.search) throw new EndpointError("query", "must not contain a query string");
  if (url.hash) throw new EndpointError("fragment", "must not contain a fragment");
  const host = hostOf(url);
  const kind = classifyHost(url, []);
  if (kind === "link_local") {
    throw new EndpointError("link_local", `${host} is a link-local address, which is refused`);
  }
  let insecure = false;
  if (url.protocol === "http:" && kind !== "loopback") {
    if (!insecureHttpHosts.map(normaliseHost).includes(host)) {
      throw new EndpointError(
        "insecure_http",
        `must use https: plain http is accepted only for loopback, or for a host listed in insecureHttpHosts (${host} is not)`,
      );
    }
    insecure = true;
  }
  return { url, origin: url.origin, insecure };
}
