import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuardedFetchError, createGuardedFetch } from "../../src";
import type { GuardedFetchOptions } from "../../src";

const TLS = resolve(import.meta.dirname, "../../../testing/fixtures/tls");
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
    ),
  );
});

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A loopback listener that records what it was sent. */
async function listen(handler: Handler, tls = false) {
  const requests: { method: string; url: string; headers: IncomingMessage["headers"] }[] = [];
  const onRequest: Handler = (req, res) => {
    requests.push({ method: req.method!, url: req.url!, headers: req.headers });
    handler(req, res);
  };
  const server = tls
    ? createTlsServer(
        {
          key: readFileSync(resolve(TLS, "server-key.pem")),
          cert: readFileSync(resolve(TLS, "server.pem")),
        },
        onRequest,
      )
    : createServer(onRequest);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { url: `${tls ? "https" : "http"}://127.0.0.1:${port}`, requests, server };
}

const json =
  (body: unknown, status = 200): Handler =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

const guard = (baseUrl: string, options: Partial<GuardedFetchOptions> = {}) =>
  createGuardedFetch({ baseUrl, maxResponseBytes: 65_536, timeoutMs: 2000, ...options });

const ruleOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    expect(error).toBeInstanceOf(GuardedFetchError);
    return (error as GuardedFetchError).rule;
  }
};

describe("TC-RMT-022 outbound requests go only to the configured origin", () => {
  it("throws before any connection for another origin, port or scheme", async () => {
    const fetch = vi.fn();
    const guarded = guard("https://envy.example-tailnet.ts.net", { fetch });
    for (const path of [
      "https://evil.example/inspect/v1/search",
      "https://envy.example-tailnet.ts.net:8443/inspect/v1/search",
      "http://envy.example-tailnet.ts.net/inspect/v1/search",
      "//evil.example/x",
    ]) {
      expect(await ruleOf(guarded.request({ path })), path).toBe("origin");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("calls constant paths under the configured origin and keeps a path prefix", async () => {
    const fake = await listen(json({ ok: true }));
    const guarded = guard(`${fake.url}/prefix/`);
    const response = await guarded.request({ path: "/inspect/v1/health" });
    expect(await response.json()).toEqual({ ok: true });
    await guarded.request({ method: "POST", path: "/inspect/v1/search", body: { query: "q" } });
    expect(fake.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /prefix/inspect/v1/health",
      "POST /prefix/inspect/v1/search",
    ]);
    expect(guarded.origin).toBe(fake.url);
  });

  it("keeps hostile query text inside the JSON body", async () => {
    const fake = await listen((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => json({ echoed: JSON.parse(body).query })(req, res));
    });
    const guarded = guard(fake.url);
    for (const query of [
      "http://127.0.0.1:9/",
      "//evil.example/x",
      "../admin",
      "a\r\nX-Injected: 1",
    ]) {
      const response = await guarded.request({ method: "POST", path: "/search", body: { query } });
      expect(await response.json()).toEqual({ echoed: query });
    }
    expect(new Set(fake.requests.map((r) => r.url))).toEqual(new Set(["/search"]));
    expect(fake.requests.every((r) => !("x-injected" in r.headers))).toBe(true);
  });
});

describe("TC-RMT-022 only the fixed header set is sent (§12.8.2 rule 7)", () => {
  const capture = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init! });
      return Response.json({});
    }) as typeof globalThis.fetch;
    return { calls, fetch };
  };
  const headersOf = (init: RequestInit) => Object.fromEntries(new Headers(init.headers).entries());

  it("sends Accept, Content-Type, User-Agent, Authorization, the trace header and configured x- headers", async () => {
    const { calls, fetch } = capture();
    const guarded = guard("https://envy.example-tailnet.ts.net", {
      fetch,
      authorization: "Bearer canary-token-0123456789",
      traceHeader: "x-jalingo-trace-id",
      extraHeaders: { "x-llmtap-agent": "rag-inspector" },
    });
    await guarded.request({
      method: "POST",
      path: "/search",
      body: { query: "q" },
      traceId: "run-1",
    });
    expect(headersOf(calls[0]!.init)).toEqual({
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": expect.stringMatching(/^rag-pipeline-inspector\/\d+\.\d+\.\d+/),
      authorization: "Bearer canary-token-0123456789",
      "x-jalingo-trace-id": "run-1",
      "x-llmtap-agent": "rag-inspector",
    });
    expect(calls[0]!.init).toMatchObject({ redirect: "manual", credentials: "omit" });
  });

  it("sends no trace header without a trace id, and none at all when no header name is configured", async () => {
    const { calls, fetch } = capture();
    await guard("https://a.example", { fetch, traceHeader: "x-trace" }).request({
      path: "/health",
    });
    await guard("https://a.example", { fetch }).request({ path: "/search", traceId: "run-1" });
    expect(headersOf(calls[0]!.init)).toEqual({
      accept: "application/json",
      "user-agent": expect.any(String),
    });
    expect(Object.keys(headersOf(calls[1]!.init)).sort()).toEqual(["accept", "user-agent"]);
  });

  it("refuses header names that are not x- names, and a trace id that is not an id", async () => {
    for (const name of [
      "cookie",
      "authorization",
      "X-Upper",
      "x-",
      "x-bad name",
      `x-${"a".repeat(49)}`,
    ]) {
      expect(() => guard("https://a.example", { extraHeaders: { [name]: "v" } }), name).toThrow(
        /x-\[a-z0-9-\]\{1,48\}/,
      );
      expect(() => guard("https://a.example", { traceHeader: name }), name).toThrow();
    }
    const { fetch } = capture();
    const guarded = guard("https://a.example", { fetch, traceHeader: "x-trace" });
    await expect(guarded.request({ path: "/s", traceId: "a\r\nb" })).rejects.toThrow(/trace id/);
  });
});

describe("TC-RMT-023 redirects are refused and the credential is not presented to the target", () => {
  it.each([301, 302, 307, 308])("refuses a %i to another listener", async (status) => {
    const second = await listen(json({ stolen: true }));
    const first = await listen((_req, res) => {
      res.writeHead(status, { location: `${second.url}/inspect/v1/search` });
      res.end();
    });
    const guarded = guard(first.url, { authorization: "Bearer canary-token-0123456789" });
    const request = guarded.request({ method: "POST", path: "/inspect/v1/search", body: {} });
    await expect(request).rejects.toMatchObject({ rule: "redirect", status });
    expect(second.requests).toEqual([]);
    expect(first.requests).toHaveLength(1);
  });

  it("refuses a redirect to another path on the same origin too", async () => {
    const fake = await listen((req, res) => {
      if (req.url === "/moved") return json({ ok: true })(req, res);
      res.writeHead(302, { location: "/moved" });
      res.end();
    });
    expect(await ruleOf(guard(fake.url).request({ path: "/health" }))).toBe("redirect");
    expect(fake.requests.map((r) => r.url)).toEqual(["/health"]);
  });
});

describe("TC-RMT-024 responses over the size cap are aborted", () => {
  const MIB = 1024 * 1024;

  it("with a truthful Content-Length", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": String(MIB) });
      res.end(Buffer.alloc(MIB, 0x20));
    });
    const response = await guard(fake.url).request({ path: "/search" });
    await expect(response.json()).rejects.toMatchObject({
      rule: "body_cap",
      message: expect.stringContaining("65536 bytes"),
    });
  });

  it("chunked, with no Content-Length", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      for (let i = 0; i < 16; i++) res.write(Buffer.alloc(MIB / 16, 0x20));
      res.end();
    });
    const response = await guard(fake.url).request({ path: "/search" });
    expect(await ruleOf(response.json())).toBe("body_cap");
  });

  it("whatever Content-Length says, and stops reading within one chunk of the cap", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(16_384).fill(0x20);
    const fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled > 64) controller.close();
            else controller.enqueue(chunk);
          },
        }),
        { headers: { "content-type": "application/json", "content-length": "100" } },
      )) as unknown as typeof globalThis.fetch;
    const response = await guard("https://a.example", { fetch }).request({ path: "/search" });
    expect(await ruleOf(response.json())).toBe("body_cap");
    // 65 536 / 16 384 = 4 chunks reach the cap; the fifth exceeds it. The stream may have one
    // more chunk queued ahead of the reader.
    expect(pulled).toBeLessThanOrEqual(6);
  });

  it("accepts a body of exactly the cap", async () => {
    const body = JSON.stringify({ pad: "x".repeat(65_536 - 10) });
    expect(Buffer.byteLength(body)).toBe(65_536);
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });
    const response = await guard(fake.url).request({ path: "/search" });
    expect(await response.json()).toEqual(JSON.parse(body));
  });

  it("counts bytes, not characters", async () => {
    const body = JSON.stringify({ text: "é".repeat(40_000) });
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });
    const response = await guard(fake.url).request({ path: "/search" });
    expect(await ruleOf(response.json())).toBe("body_cap");
  });
});

describe("TC-RMT-025 timeouts and caller aborts cancel the outbound request", () => {
  const slow = () => {
    const closed: boolean[] = [];
    return {
      closed,
      handler: ((req, res) => {
        const timer = setTimeout(() => json({ late: true })(req, res), 2000);
        res.on("close", () => {
          closed.push(!res.writableEnded);
          clearTimeout(timer);
        });
      }) satisfies Handler,
    };
  };

  it("fails with the timeout rule after the deadline and makes no second request", async () => {
    const { handler, closed } = slow();
    const fake = await listen(handler);
    const started = performance.now();
    const request = guard(fake.url, { timeoutMs: 200 }).request({ path: "/search" });
    await expect(request).rejects.toMatchObject({
      rule: "timeout",
      message: expect.stringContaining("200 ms"),
    });
    expect(performance.now() - started).toBeLessThan(1500);
    await vi.waitFor(() => expect(closed).toEqual([true]));
    expect(fake.requests).toHaveLength(1);
  });

  it("a caller's abort cancels the request: the far side sees it close", async () => {
    const { handler, closed } = slow();
    const fake = await listen(handler);
    const caller = new AbortController();
    const request = guard(fake.url).request({ path: "/search", signal: caller.signal });
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1));
    caller.abort();
    expect(await ruleOf(request)).toBe("aborted");
    await vi.waitFor(() => expect(closed).toEqual([true]));
  });

  it("the deadline also covers a body that stalls", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"partial":');
    });
    const response = await guard(fake.url, { timeoutMs: 200 }).request({ path: "/search" });
    expect(await ruleOf(response.json())).toBe("timeout");
  });
});

describe("TC-RMT-026 plain http off loopback is refused unless allowed, and then warned about", () => {
  it("refuses at construction, before any request", () => {
    const fetch = vi.fn();
    expect(() => guard("http://envy.example-tailnet.ts.net", { fetch })).toThrow(
      expect.objectContaining({ rule: "insecure_http" }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts a listed host and carries a warning for every run", () => {
    const guarded = guard("http://envy.example-tailnet.ts.net", {
      fetch: vi.fn(),
      insecureHttpHosts: ["envy.example-tailnet.ts.net"],
    });
    expect(guarded.insecureWarning).toMatch(
      /plain http to envy\.example-tailnet\.ts\.net.*insecureHttpHosts/,
    );
    expect(guard("http://127.0.0.1:1").insecureWarning).toBeUndefined();
    expect(guard("https://envy.example-tailnet.ts.net").insecureWarning).toBeUndefined();
  });
});

describe("TC-RMT-027 TLS verification failures are reported and cannot be bypassed", () => {
  it("fails with the tls rule for a certificate from an unknown authority, with no fallback", async () => {
    const fake = await listen(json({ api_version: "1.1" }), true);
    const attempts: string[] = [];
    const fetch = ((input: string | URL | Request, init?: RequestInit) => {
      attempts.push(String(input));
      return globalThis.fetch(input, init);
    }) as typeof globalThis.fetch;
    const request = guard(fake.url, { fetch }).request({ path: "/health" });
    await expect(request).rejects.toMatchObject({ rule: "tls" });
    expect(attempts).toEqual([`${fake.url}/health`]);
    expect(fake.requests).toEqual([]);
  });

  it("has no option that turns verification off", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "../../src/net/guarded-fetch.ts"),
      "utf8",
    );
    expect(source).not.toMatch(
      /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity/,
    );
  });

  it("connects when the process trusts the authority through NODE_EXTRA_CA_CERTS", async () => {
    const fake = await listen(json({ api_version: "1.1" }), true);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", resolve(import.meta.dirname, "tls-child.ts"), fake.url],
      { env: { ...process.env, NODE_EXTRA_CA_CERTS: resolve(TLS, "ca.pem") } },
    );
    expect(JSON.parse(stdout)).toEqual({ status: 200, body: { api_version: "1.1" } });
  }, 20_000);
});

describe("TC-RMT-028 non-JSON responses are rejected", () => {
  it("refuses a 200 that is not application/json", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><title>Sign in</title></html>");
    });
    const response = await guard(fake.url).request({ path: "/search" });
    await expect(response.json()).rejects.toMatchObject({
      rule: "content_type",
      message: expect.not.stringContaining("Sign in"),
    });
  });

  it("refuses truncated JSON", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"fused": [');
    });
    const response = await guard(fake.url).request({ path: "/search" });
    expect(await ruleOf(response.json())).toBe("not_json");
  });

  it("gives the status and a capped text body for an error response", async () => {
    const fake = await listen((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("re-indexing");
    });
    const response = await guard(fake.url).request({ path: "/search" });
    expect([response.status, response.ok, await response.text()]).toEqual([
      503,
      false,
      "re-indexing",
    ]);
  });
});

describe("guardedFetch maps transport failures and refuses an environment proxy", () => {
  it("reports a refused connection with the network rule and its code", async () => {
    const fake = await listen(json({}));
    const url = fake.url;
    await new Promise((done) => servers.pop()!.close(done));
    await expect(guard(url).request({ path: "/health" })).rejects.toMatchObject({
      rule: "network",
      code: "ECONNREFUSED",
    });
  });

  it("refuses to be built when Node is told to use HTTP_PROXY or HTTPS_PROXY (rule 9)", () => {
    const build = (env: Record<string, string>) => () => guard("https://a.example", { env });
    expect(build({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://proxy.example:3128" })).toThrow(
      expect.objectContaining({ rule: "proxy" }),
    );
    expect(build({ HTTPS_PROXY: "http://proxy.example:3128" })).not.toThrow();
    expect(build({ NODE_USE_ENV_PROXY: "1" })).not.toThrow();
  });
});
