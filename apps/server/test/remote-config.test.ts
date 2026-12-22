import { describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { createRuntime } from "../src/runtime";
import { readJson } from "./helpers";

const CANARY = "rpi-canary-token-5f0c1d2e3a4b";
const URL_ = "https://envy.example-tailnet.ts.net";

const remote = (options: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: "jalingo",
  kind: "remote-pipeline",
  options: { url: URL_, profile: "jalingo-v1", tokenEnv: "JALINGO_INSPECT_TOKEN", ...options },
  ...extra,
});

const load = (
  adapter: unknown,
  env: Record<string, string> = { JALINGO_INSPECT_TOKEN: CANARY },
  file: Record<string, unknown> = {},
) =>
  loadConfig({
    argv: [],
    env,
    cwd: "/w",
    readFile: (p) =>
      p === "/w/rag-inspector.config.json"
        ? JSON.stringify({ adapters: [adapter], ...file })
        : undefined,
  });

const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error("expected a ConfigError");
};

describe("TC-RMT-016 a valid remote-pipeline configuration loads with defaults", () => {
  it("fills apiVersion, timeoutMs, maxResponseBytes and generation", () => {
    const { config } = load(remote());
    expect(config.adapters[0]!.options).toEqual({
      url: URL_,
      profile: "jalingo-v1",
      tokenEnv: "JALINGO_INSPECT_TOKEN",
      apiVersion: "1",
      timeoutMs: 15_000,
      maxResponseBytes: 2 * 1024 * 1024,
      generation: "private",
    });
  });

  it("keeps the token in adapterSecrets, never in options", () => {
    const { config } = load(remote());
    expect(config.adapterSecrets).toEqual({ jalingo: CANARY });
    expect(JSON.stringify(config.adapters)).not.toContain(CANARY);
    expect(JSON.stringify(config)).not.toContain(CANARY);
  });

  it("takes explicit values within their limits", () => {
    const options = {
      apiVersion: "1",
      timeoutMs: 5000,
      maxResponseBytes: 65_536,
      generation: "any",
      traceHeader: "x-jalingo-trace-id",
    };
    expect(load(remote(options)).config.adapters[0]!.options).toMatchObject(options);
  });

  it.each([
    [{ timeoutMs: 20_000 }, /options\.timeoutMs.*15000/],
    [{ maxResponseBytes: 1024 }, /options\.maxResponseBytes.*65536.*8388608/],
    [{ maxResponseBytes: 64 * 1024 * 1024 }, /options\.maxResponseBytes.*65536.*8388608/],
    [{ generation: "public" }, /options\.generation.*private.*skip.*any/],
    [{ traceHeader: "X-Trace" }, /options\.traceHeader/],
    [{ profile: "jalingo-v9" }, /options\.profile.*jalingo-v1/],
    [{ rejectUnauthorized: false }, /options.*rejectUnauthorized/],
  ])("refuses %o, naming the key and its limits", (options, message) => {
    expect(failure(() => load(remote(options)))).toMatch(message);
  });

  it("honours a larger timeouts.searchMs as the ceiling", () => {
    const { config } = load(
      remote({ timeoutMs: 20_000 }),
      { JALINGO_INSPECT_TOKEN: CANARY },
      {
        timeouts: { searchMs: 30_000 },
      },
    );
    expect(config.adapters[0]!.options.timeoutMs).toBe(20_000);
  });
});

describe("TC-RMT-017 a token in the config file stops startup", () => {
  it.each([
    [{ token: CANARY }, "options.token"],
    [{ key: CANARY }, "options.key"],
    [{ apiKey: CANARY }, "options.apiKey"],
    [{ headers: { Authorization: `Bearer ${CANARY}` } }, "options.headers"],
  ])("refuses %o, says to use tokenEnv and does not print the value", (options, key) => {
    const message = failure(() => load(remote(options)));
    expect(message).toMatch(/^Invalid configuration/);
    expect(message).toContain(key);
    expect(message).toMatch(/tokenEnv/);
    expect(message).not.toContain(CANARY);
  });

  it("refuses an embeddingProvider: the remote pipeline embeds the query", () => {
    const message = failure(() => load(remote({}, { embeddingProvider: "voyage:voyage-3.5" })));
    expect(message).toMatch(/adapters\.0\.embeddingProvider.*remote pipeline embeds the query/);
  });
});

describe("TC-RMT-021 URL rules are enforced at startup", () => {
  it.each([
    ["https://user:pw@envy.example-tailnet.ts.net", /options\.url.*user name or password/],
    ["https://envy.example-tailnet.ts.net/?a=1", /options\.url.*query/],
    ["https://envy.example-tailnet.ts.net/#x", /options\.url.*fragment/],
    ["file:///etc/passwd", /options\.url.*https/],
    ["ftp://envy.example-tailnet.ts.net", /options\.url.*https/],
    ["http://envy.example-tailnet.ts.net", /options\.url.*insecureHttpHosts/],
    ["https://169.254.169.254", /options\.url.*link-local/],
  ])("refuses %s", (url, message) => {
    const text = failure(() => load(remote({ url })));
    expect(text).toMatch(message);
    expect(text).not.toContain("pw@");
  });

  it("accepts loopback http, a listed insecure host, and a path prefix", () => {
    expect(load(remote({ url: "http://127.0.0.1:8787" })).config.adapters[0]!.options.url).toBe(
      "http://127.0.0.1:8787",
    );
    const listed = load(remote({ url: "http://envy.lan:8787" }), {
      JALINGO_INSPECT_TOKEN: CANARY,
      RPI_INSECURE_HTTP_HOSTS: "envy.lan, other.lan",
    });
    expect(listed.config.insecureHttpHosts).toEqual(["envy.lan", "other.lan"]);
    expect(load(remote({ url: `${URL_}/prefix/` })).config.adapters[0]!.options.url).toBe(
      `${URL_}/prefix/`,
    );
  });

  it("reads privateHosts from the file and RPI_PRIVATE_HOSTS", () => {
    expect(
      load(remote(), { JALINGO_INSPECT_TOKEN: CANARY, RPI_PRIVATE_HOSTS: "envy.lan" }).config
        .privateHosts,
    ).toEqual(["envy.lan"]);
    expect(load(remote(), undefined, { privateHosts: ["a.lan"] }).config.privateHosts).toEqual([
      "a.lan",
    ]);
  });
});

describe("TC-RMT-018 unset or short token variable", () => {
  it("starts with a warning naming the variable when it is unset", () => {
    const { config, warnings } = load(remote(), {});
    expect(config.adapterSecrets).toEqual({});
    expect(warnings.join("\n")).toMatch(
      /JALINGO_INSPECT_TOKEN is not set: the jalingo adapter cannot connect/,
    );
  });

  it("refuses a token under 16 characters without printing it", () => {
    const { config, warnings } = load(remote(), { JALINGO_INSPECT_TOKEN: "short-tok1" });
    expect(config.adapterSecrets).toEqual({});
    const text = warnings.join("\n");
    expect(text).toMatch(/JALINGO_INSPECT_TOKEN.*at least 16 characters/);
    expect(text).not.toContain("short-tok1");
  });

  it("reports the problem as a startup issue the adapter can name at connect", () => {
    expect(load(remote(), {}).config.adapterSecretProblems).toEqual({
      jalingo: "JALINGO_INSPECT_TOKEN is not set",
    });
    expect(
      load(remote(), { JALINGO_INSPECT_TOKEN: "short-tok1" }).config.adapterSecretProblems,
    ).toEqual({ jalingo: "JALINGO_INSPECT_TOKEN must be at least 16 characters" });
  });
});

describe("TC-RMT-019 GET /adapters shows the variable's name and tokenSet, never the token", () => {
  const appWith = (env: Record<string, string>) => {
    const { config } = load(remote(), { RPI_TEST_MODE: "1", ...env });
    return createApp({ config, ...createRuntime(config, () => {}) });
  };

  it("lists tokenEnv in full and tokenSet: true", async () => {
    const res = await appWith({ JALINGO_INSPECT_TOKEN: CANARY }).request("/adapters");
    const text = await res.clone().text();
    const remoteEntry = (await readJson(res)).adapters.find(
      (a: { id: string }) => a.id === "jalingo",
    );
    expect(remoteEntry.options.tokenEnv).toBe("JALINGO_INSPECT_TOKEN");
    expect(remoteEntry.tokenSet).toBe(true);
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain(CANARY.slice(3, -4));
  });

  it("tokenSet is false when the variable is unset or refused", async () => {
    for (const env of [{}, { JALINGO_INSPECT_TOKEN: "short-tok1" }] as Record<string, string>[]) {
      const res = await appWith(env).request("/adapters");
      const entry = (await readJson(res)).adapters.find((a: { id: string }) => a.id === "jalingo");
      expect(entry.tokenSet).toBe(false);
    }
  });

  it("the token is one of the secrets the scrubber masks", async () => {
    const { secretsOf } = await import("../src/redact");
    const { config } = load(remote());
    expect(secretsOf(config)).toContain(CANARY);
  });
});

describe("TC-RMT-030 a plain-http embeddings base URL at startup and on every run", () => {
  const withBase = (env: Record<string, string>) =>
    loadConfig({ argv: [], env, cwd: "/w", readFile: () => undefined });

  it("refuses plain http off loopback unless the host is listed in insecureHttpHosts", () => {
    expect(
      failure(() => withBase({ OPENAI_BASE_URL: "http://embeddings.internal.example:8080/v1" })),
    ).toMatch(/openaiBaseUrl.*insecureHttpHosts/);
    expect(() =>
      withBase({
        OPENAI_BASE_URL: "http://embeddings.internal.example:8080/v1",
        RPI_INSECURE_HTTP_HOSTS: "embeddings.internal.example",
      }),
    ).not.toThrow();
    expect(() => withBase({ OPENAI_BASE_URL: "http://localhost:11434/v1" })).not.toThrow();
  });

  it("an adapter whose embedding endpoint is insecure warns on every search", async () => {
    const { withTransportWarning } = await import("../src/runtime");
    const warnings: string[] = [];
    const search = vi.fn(async () => []);
    const adapter = withTransportWarning(
      {
        name: "stub",
        kind: "in-memory",
        connect: async () => {},
        search,
        capabilities: () => ({
          nativeMetric: "cosine_similarity",
          supportsRejected: true,
          maxTopK: 50,
        }),
      },
      "Using plain http to embeddings.internal.example",
    );
    for (let run = 0; run < 2; run++) {
      await adapter.search(
        "q",
        { topK: 5, threshold: 0.5, includeRejected: true },
        {
          warn: (m) => warnings.push(m),
        },
      );
    }
    expect(warnings).toEqual([
      "Using plain http to embeddings.internal.example",
      "Using plain http to embeddings.internal.example",
    ]);
    expect(search).toHaveBeenCalledTimes(2);
  });
});
