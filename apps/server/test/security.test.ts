import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { startServer } from "../src/server";
import { createApp } from "../src/app";
import { captureLogs, postJson, readJson, testApp } from "./helpers";

const QUERY = { query: "How long do refunds take?", adapterId: "sample" };

const configFor = (argv: string[], env: Record<string, string>) =>
  loadConfig({
    argv: ["--port", "0", ...argv],
    env: { RPI_TEST_MODE: "1", ...env },
    cwd: process.cwd(),
    readFile: () => undefined,
  }).config;

describe("TC-SEC-001 non-loopback bind requires an explicit flag", () => {
  it("refuses RPI_HOST=0.0.0.0 with an explanation", async () => {
    const start = startServer(configFor([], { RPI_HOST: "0.0.0.0" }));
    await expect(start).rejects.toBeInstanceOf(ConfigError);
    await expect(start).rejects.toThrow(/0\.0\.0\.0.*--allow-remote/s);
  });

  it("starts with --allow-remote and reports a prominent warning", async () => {
    const warnings: string[] = [];
    const server = await startServer(configFor(["--allow-remote"], { RPI_HOST: "0.0.0.0" }), {
      warn: (message) => warnings.push(message),
    });
    try {
      expect((server.address() as AddressInfo).address).toBe("0.0.0.0");
      expect(warnings.join("\n")).toMatch(/listening on 0\.0\.0\.0/i);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("TC-SEC-002 Host header allowlist blocks DNS rebinding", () => {
  const withHost = (host: string) => postJson(QUERY, { host });

  it("rejects a foreign Host with 403 before any route runs", async () => {
    const { app } = testApp();
    for (const host of ["evil.example:3333", "evil.example", "127.0.0.1.evil.example:3333"]) {
      const res = await app.request("/query", withHost(host));
      expect(res.status, host).toBe(403);
      expect((await readJson(res)).error).toMatchObject({
        code: "HOST_NOT_ALLOWED",
        message: expect.stringContaining(host.split(":")[0]!),
      });
    }
    expect((await app.request("/health", { headers: { host: "evil.example" } })).status).toBe(403);
  });

  it("logs the rejected request", async () => {
    const { config, runtime } = testApp();
    const logs = captureLogs();
    const app = createApp({ config, ...runtime, logger: logs.logger });
    await app.request("/health", { headers: { host: "evil.example" } });
    expect(logs.entries()).toContainEqual(
      expect.objectContaining({ event: "request", path: "/health", status: 403 }),
    );
  });

  it("allows localhost, 127.0.0.1 and [::1] on any port", async () => {
    const { app } = testApp();
    for (const host of ["localhost:3333", "127.0.0.1:3333", "[::1]:3333", "localhost"]) {
      const res = await app.request("/query", withHost(host));
      expect(res.status, host).toBe(200);
    }
  });

  it("also allows the bind host and RPI_ALLOWED_HOSTS when remote access is on", async () => {
    const { app } = testApp({ RPI_HOST: "192.168.1.20", RPI_ALLOWED_HOSTS: "inspector.lan" });
    expect((await app.request("/health", { headers: { host: "inspector.lan:3333" } })).status).toBe(
      200,
    );
    expect((await app.request("/health", { headers: { host: "192.168.1.20:3333" } })).status).toBe(
      200,
    );
    expect((await app.request("/health", { headers: { host: "evil.example" } })).status).toBe(403);
  });
});

describe("TC-SEC-003 CORS rejects foreign origins", () => {
  const preflight = (origin: string) =>
    testApp().app.request("/query", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" },
    });

  it("gives no Access-Control-Allow-Origin to a foreign origin", async () => {
    for (const origin of ["https://evil.example", "http://localhost.evil.example:5173", "null"]) {
      expect(
        (await preflight(origin)).headers.get("access-control-allow-origin"),
        origin,
      ).toBeNull();
    }
  });

  it("allows the Vite dev origins", async () => {
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173"]) {
      expect((await preflight(origin)).headers.get("access-control-allow-origin")).toBe(origin);
    }
  });

  it("does not answer a simple cross-origin POST with CORS headers either", async () => {
    const res = await testApp().app.request(
      "/query",
      postJson(QUERY, { origin: "https://evil.example" }),
    );
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("TC-SEC-004 request size and field limits are enforced on every endpoint", () => {
  const big = "x".repeat(2 * 1024 * 1024);

  it("413 for a 2 MB body on each POST endpoint", async () => {
    const { app } = testApp();
    for (const path of ["/query", "/query/stream", "/tokens/count", "/adapters/sample/connect"]) {
      const res = await app.request(path, postJson({ ...QUERY, pad: big }));
      expect(res.status, path).toBe(413);
      expect((await readJson(res)).error.code, path).toBe("VALIDATION_ERROR");
    }
  });

  it.each([
    ["topK 1000", { topK: 1000 }, "topK"],
    [
      "a 50,000-char template",
      { systemPromptTemplate: "{{chunks}}".padEnd(50_000, "x") },
      "systemPromptTemplate",
    ],
    ["a 4001-char query", { query: "q".repeat(4001) }, "query"],
    ["maxTokens 100000", { maxTokens: 100_000 }, "maxTokens"],
  ])("400 VALIDATION_ERROR for %s on /query and /query/stream", async (_label, patch, field) => {
    const { app } = testApp();
    for (const path of ["/query", "/query/stream"]) {
      const res = await app.request(path, postJson({ ...QUERY, ...patch }));
      expect(res.status, path).toBe(400);
      const { error } = await readJson(res);
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.details.issues.map((i: { path: string }) => i.path)).toContain(field);
    }
  });
});

describe("TC-RMT-058 POST without application/json is refused before the pipeline runs", () => {
  const spied = () => {
    const { app, runtime } = testApp();
    const get = vi.spyOn(runtime.registry, "get");
    const reconnect = vi.spyOn(runtime.registry, "reconnect");
    return { app, calls: () => get.mock.calls.length + reconnect.mock.calls.length };
  };
  const body = JSON.stringify(QUERY);
  const ROUTES = ["/query", "/query/stream", "/tokens/count", "/adapters/sample/connect"];

  it.each(ROUTES)("415 for text/plain, form and untyped bodies on %s", async (route) => {
    const { app, calls } = spied();
    const requests: RequestInit[] = [
      { method: "POST", headers: { "content-type": "text/plain" }, body },
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "query=refunds&adapterId=sample",
      },
      // Bytes carry no implicit type; the length is what declares a body over HTTP.
      {
        method: "POST",
        headers: { "content-length": String(Buffer.byteLength(body)) },
        body: new TextEncoder().encode(body),
      },
    ];
    for (const init of requests) {
      const res = await app.request(route, init);
      expect(res.status).toBe(415);
      expect((await readJson(res)).error).toMatchObject({
        code: "VALIDATION_ERROR",
        message: expect.stringContaining("application/json"),
        requestId: expect.any(String),
      });
    }
    expect(calls()).toBe(0);
  });

  it("never parses a body that is not declared as JSON, even with no length", async () => {
    const { app, calls } = spied();
    const res = await app.request("/query", {
      method: "POST",
      body: new TextEncoder().encode(body),
    });
    expect(res.status).toBe(415);
    expect(calls()).toBe(0);
  });

  it("accepts application/json with a charset, and a connect request with no body", async () => {
    const { app } = testApp();
    const typed = await app.request(
      "/query",
      postJson(QUERY, { "content-type": "application/json; charset=utf-8" }),
    );
    expect(typed.status).toBe(200);
    expect((await app.request("/adapters/sample/connect", { method: "POST" })).status).toBe(200);
  });

  it("accepts a connect request with no body over real HTTP", async () => {
    const server = await startServer(configFor([], {}));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/adapters/sample/connect`, {
        method: "POST",
      });
      expect(res.status).toBe(200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("TC-RMT-059 a foreign Origin is refused; the UI and command-line clients are not", () => {
  it("403 ORIGIN_NOT_ALLOWED before any route runs, on POST and GET, with no CORS headers", async () => {
    const { app, runtime } = testApp();
    const get = vi.spyOn(runtime.registry, "get");
    const list = vi.spyOn(runtime.registry, "list");
    for (const origin of ["https://evil.example", "http://localhost.evil.example:5173", "null"]) {
      for (const res of [
        await app.request("/query", postJson(QUERY, { origin })),
        await app.request("/adapters", { headers: { origin } }),
        await app.request("/query", {
          method: "OPTIONS",
          headers: { origin, "access-control-request-method": "POST" },
        }),
      ]) {
        expect(res.status, origin).toBe(403);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
        expect((await readJson(res)).error).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
      }
    }
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("allows a configured origin, the server's own origin and no Origin at all", async () => {
    const { app } = testApp();
    for (const headers of [
      { origin: "http://localhost:5173" },
      { origin: "http://127.0.0.1:3333", host: "127.0.0.1:3333" },
      {},
    ] as Record<string, string>[]) {
      const res = await app.request("/query", postJson(QUERY, headers));
      expect(res.status, JSON.stringify(headers)).toBe(200);
    }
  });

  it("does not treat another port on the same host as the server's own origin", async () => {
    const { app } = testApp();
    const res = await app.request(
      "/query",
      postJson(QUERY, { origin: "http://127.0.0.1:8080", host: "127.0.0.1:3333" }),
    );
    expect(res.status).toBe(403);
  });

  it("logs the refusal without the pipeline having run", async () => {
    const { config, runtime } = testApp();
    const logs = captureLogs();
    const app = createApp({ config, ...runtime, logger: logs.logger });
    await app.request("/query", postJson(QUERY, { origin: "https://evil.example" }));
    expect(logs.entries()).toContainEqual(
      expect.objectContaining({ event: "request", path: "/query", status: 403 }),
    );
    expect(logs.entries().some((e) => e.event === "stage_start")).toBe(false);
  });
});
