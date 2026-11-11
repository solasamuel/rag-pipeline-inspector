import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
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
