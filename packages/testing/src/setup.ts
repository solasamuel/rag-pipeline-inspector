// Vitest setup file: fail any test that tries to reach a non-loopback host.
// Loopback stays open for local service containers (Chroma, Postgres) and in-process servers.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const realFetch = globalThis.fetch;

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input, "http://localhost");
  return new URL(input.url, "http://localhost");
}

globalThis.fetch = (async (input, init) => {
  const url = urlOf(input);
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(
      `Network access is blocked in tests: ${url.href}. Inject a fake transport or mock the request.`,
    );
  }
  return realFetch(input, init);
}) as typeof fetch;
