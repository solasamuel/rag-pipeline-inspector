import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";

const files = (map: Record<string, unknown>) => (path: string) =>
  path in map ? JSON.stringify(map[path]) : undefined;

describe("TC-FND-009 configuration precedence CLI > env > file > defaults", () => {
  const readFile = files({ "/w/rag-inspector.config.json": { port: 4000 } });
  const load = (argv: string[], env: Record<string, string>, rf = readFile) =>
    loadConfig({ argv, env, cwd: "/w", readFile: rf }).config.port;

  it("resolves in documented order", () => {
    expect(load(["--port", "4002"], { RPI_PORT: "4001" })).toBe(4002);
    expect(load([], { RPI_PORT: "4001" })).toBe(4001);
    expect(load([], {})).toBe(4000);
    expect(load([], {}, files({}))).toBe(3333);
  });

  it("reads an explicit --config path", () => {
    const rf = files({ "/elsewhere/c.json": { port: 5000 } });
    expect(load(["--config", "/elsewhere/c.json"], {}, rf)).toBe(5000);
  });
});

describe("TC-FND-010 invalid configuration fails fast with a readable message", () => {
  it("names an invalid adapter kind and lists allowed values", () => {
    const readFile = files({
      "/w/rag-inspector.config.json": {
        adapters: [{ id: "p", kind: "pinecone", options: {} }],
      },
    });
    expect(() => loadConfig({ argv: [], env: {}, cwd: "/w", readFile })).toThrowError(ConfigError);
    expect(() => loadConfig({ argv: [], env: {}, cwd: "/w", readFile })).toThrow(
      /adapters\.0\.kind.*in-memory.*chroma.*supabase.*file-directory/s,
    );
  });

  it("names an invalid port", () => {
    expect(() =>
      loadConfig({ argv: [], env: { RPI_PORT: "abc" }, cwd: "/w", readFile: files({}) }),
    ).toThrow(/port/);
  });

  it("rejects unparseable config files", () => {
    expect(() => loadConfig({ argv: [], env: {}, cwd: "/w", readFile: () => "{ nope" })).toThrow(
      /rag-inspector\.config\.json.*JSON/s,
    );
  });

  it("starts without ANTHROPIC_API_KEY but warns that generation is disabled", () => {
    const { warnings, config } = loadConfig({ argv: [], env: {}, cwd: "/w", readFile: files({}) });
    expect(config.anthropicApiKey).toBeUndefined();
    expect(warnings.join("\n")).toMatch(/ANTHROPIC_API_KEY.*generation is disabled/i);
  });

  it("does not warn about the API key in test mode", () => {
    const { warnings } = loadConfig({
      argv: [],
      env: { RPI_TEST_MODE: "1" },
      cwd: "/w",
      readFile: files({}),
    });
    expect(warnings).toEqual([]);
  });
});

describe("TC-FND-011 zero-config start uses the bundled sample adapter", () => {
  it("defaults to a single in-memory 'sample' adapter on fixtures/sample.json", () => {
    const { config } = loadConfig({ argv: [], env: {}, cwd: "/w", readFile: files({}) });
    expect(config.adapters).toEqual([
      {
        id: "sample",
        kind: "in-memory",
        options: { path: "fixtures/sample.json" },
        // The bundled sample was embedded with the offline fake provider.
        embeddingProvider: "fake:256",
      },
    ]);
    expect(config.host).toBe("127.0.0.1");
    expect(config.model).toBe("claude-sonnet-5-5");
  });
});

describe("CORS origins", () => {
  it("defaults to the Vite dev origin and can be overridden with RPI_CORS_ORIGINS", () => {
    const load = (env: Record<string, string>) =>
      loadConfig({ argv: [], env, cwd: "/w", readFile: files({}) }).config.corsOrigins;
    expect(load({})).toEqual(["http://localhost:5173", "http://127.0.0.1:5173"]);
    expect(load({ RPI_CORS_ORIGINS: "http://127.0.0.1:5174, http://localhost:5174" })).toEqual([
      "http://127.0.0.1:5174",
      "http://localhost:5174",
    ]);
  });
});
