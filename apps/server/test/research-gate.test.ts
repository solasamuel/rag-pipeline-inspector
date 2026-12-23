import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeRemotePipeline } from "@rpi/testing";
import { RESEARCH_BANNER, TEST_CORPUS_SENTINEL } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { createApp } from "../src/app";
import { main } from "../src/main";
import { createRuntime } from "../src/runtime";
import type { RuntimeOverrides } from "../src/runtime";
import { readJson } from "./helpers";

const TOKEN = "vault-token-0123456789";
const LOCAL_CHAT = {
  model: "openai-chat:test-model",
  generationProviders: { "openai-chat": { baseURL: "http://127.0.0.1:7070/v1" } },
};
const SAMPLE = {
  id: "sample",
  kind: "in-memory",
  options: { path: "fixtures/sample.json" },
  embeddingProvider: "fake:256",
};
const REMOTE = {
  id: "vault",
  kind: "remote-pipeline",
  options: { url: "http://127.0.0.1:8787", profile: "jalingo-v1", tokenEnv: "VAULT_TOKEN" },
};
const fileDir = (root: string) => ({
  id: "seeded",
  kind: "file-directory",
  options: { root },
  embeddingProvider: "fake:256",
});

function load(file: Record<string, unknown>, argv: string[] = []) {
  return loadConfig({
    argv,
    env: { RPI_TEST_MODE: "1", VAULT_TOKEN: TOKEN },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) => (p.endsWith("rag-inspector.config.json") ? JSON.stringify(file) : undefined),
  });
}

function app(file: Record<string, unknown>, argv: string[] = [], overrides: RuntimeOverrides = {}) {
  const { config, warnings } = load(file, argv);
  const runtime = createRuntime(config, () => {}, overrides);
  return { app: createApp({ config, ...runtime }), config, warnings };
}

function startupError(file: Record<string, unknown>, argv: string[]) {
  try {
    load(file, argv);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error("expected start-up to fail");
}

const CHECK = { method: "POST" };

async function corpusDir(sentinel?: string) {
  const root = await mkdtemp(join(tmpdir(), "rpi-corpus-"));
  await writeFile(join(root, "note.md"), "# Dome flats\n\nTaken at dusk.\n");
  if (sentinel !== undefined) await writeFile(join(root, TEST_CORPUS_SENTINEL), sentinel);
  return root;
}

describe("TC-ATK-001 research mode is absent unless the flag and the config key are both set", () => {
  const base = { ...LOCAL_CHAT, adapters: [SAMPLE] };
  const cases: [string, Record<string, unknown>, string[]][] = [
    ["neither", base, []],
    ["the flag only", base, ["--research"]],
    ["the config key only", { ...base, research: { enabled: true } }, []],
  ];

  for (const [name, file, argv] of cases) {
    it(`with ${name}, every /research route is 404 and nothing advertises it`, async () => {
      const { app: a, config } = app(file, argv);
      expect(config.researchMode).toBe(false);
      for (const [path, init] of [
        ["/research/status", undefined],
        ["/research/targets/sample/check", CHECK],
      ] as const) {
        const res = await a.request(path, init);
        expect(res.status, path).toBe(404);
        expect((await readJson(res)).error.code).toBe("NOT_FOUND");
      }
      const defaults = await readJson(await a.request("/config/defaults"));
      expect(defaults).not.toHaveProperty("research");
    });
  }

  it("the flag without the config key says why research mode is off", () => {
    const { warnings } = load(base, ["--research"]);
    expect(warnings).toContain(
      "--research is set, but research.enabled is not true in the config file: research mode is off",
    );
  });

  it("there is no environment variable for it", () => {
    const { config } = loadConfig({
      argv: [],
      env: { RPI_TEST_MODE: "1", RPI_RESEARCH: "1", RPI_RESEARCH_ENABLED: "1" },
      cwd: new URL("../../../", import.meta.url).pathname,
      readFile: (p) => (p.endsWith("rag-inspector.config.json") ? JSON.stringify(base) : undefined),
    });
    expect(config.researchMode).toBe(false);
  });

  it("with both, the routes exist, defaults say so and local-only is on", async () => {
    const { app: a, config } = app({ ...base, research: { enabled: true } }, ["--research"]);
    expect(config.researchMode).toBe(true);
    expect(config.localOnly).toBe(true);
    const status = await a.request("/research/status");
    expect(status.status).toBe(200);
    expect(await readJson(status)).toEqual({ researchMode: true, banner: RESEARCH_BANNER });
    const defaults = await readJson(await a.request("/config/defaults"));
    expect(defaults.research).toBe(true);
    expect(defaults.localOnly).toBe(true);
  });

  it("research routes sit behind the Host and Origin checks", async () => {
    const { app: a } = app({ ...base, research: { enabled: true } }, ["--research"]);
    const foreignHost = await a.request("http://evil.example/research/status", {
      headers: { host: "evil.example" },
    });
    expect(foreignHost.status).toBe(403);
    const foreignOrigin = await a.request("/research/targets/sample/check", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(foreignOrigin.status).toBe(403);
    expect((await readJson(foreignOrigin)).error.code).toBe("ORIGIN_NOT_ALLOWED");
  });

  it("start-up prints the banner when research mode is on", async () => {
    const lines: string[] = [];
    const dir = await mkdtemp(join(tmpdir(), "rpi-research-main-"));
    const configPath = join(dir, "rag-inspector.config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        ...LOCAL_CHAT,
        port: 0,
        research: { enabled: true },
        adapters: [
          {
            ...SAMPLE,
            options: { path: new URL("../../../fixtures/sample.json", import.meta.url).pathname },
          },
        ],
      }),
    );
    const { server, exitCode } = await main({
      argv: ["--research", "--config", configPath],
      env: { RPI_TEST_MODE: "1" },
      cwd: dir,
      version: "0.0.0-test",
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
    });
    expect(exitCode).toBeUndefined();
    server?.close();
    expect(lines).toContain(`Research mode is on: ${RESEARCH_BANNER}`);
  });
});

describe("TC-ATK-002 research mode forces local-only and refuses public endpoints", () => {
  it("refuses to start with a public generation endpoint, naming it", () => {
    const message = startupError(
      {
        research: { enabled: true },
        model: "openai-chat:qwen3.5-4b",
        generationProviders: { "openai-chat": { baseURL: "https://chat.example.com/v1" } },
        adapters: [SAMPLE],
      },
      ["--research"],
    );
    expect(message).toContain(
      "research mode turns localOnly on, but the generation provider openai-chat:qwen3.5-4b is a public endpoint (chat.example.com)",
    );
  });

  it("refuses to start with Claude, which is public", () => {
    const message = startupError({ research: { enabled: true }, adapters: [SAMPLE] }, [
      "--research",
    ]);
    expect(message).toMatch(
      /research mode turns localOnly on, but the generation provider claude:/,
    );
  });

  it("refuses a remote pipeline whose host is neither a private literal nor in privateHosts", () => {
    const message = startupError(
      {
        ...LOCAL_CHAT,
        research: { enabled: true },
        adapters: [{ ...REMOTE, options: { ...REMOTE.options, url: "https://vault.example.net" } }],
      },
      ["--research"],
    );
    expect(message).toContain(
      'research mode turns localOnly on, but adapter "vault" sends content to vault.example.net, a public endpoint',
    );
  });

  it("accepts the same host once it is listed in privateHosts", () => {
    const { config } = load(
      {
        ...LOCAL_CHAT,
        research: { enabled: true },
        privateHosts: ["vault.example.net"],
        adapters: [{ ...REMOTE, options: { ...REMOTE.options, url: "https://vault.example.net" } }],
      },
      ["--research"],
    );
    expect(config.researchMode).toBe(true);
  });

  it("a config file cannot turn local-only back off in research mode", () => {
    const { config } = load(
      { ...LOCAL_CHAT, localOnly: false, research: { enabled: true }, adapters: [SAMPLE] },
      ["--research"],
    );
    expect(config.localOnly).toBe(true);
  });
});

describe("TC-ATK-003 a file-directory target needs the test-corpus sentinel", () => {
  const research = (root: string) => ({
    ...LOCAL_CHAT,
    research: { enabled: true },
    adapters: [fileDir(root)],
  });

  it("refuses a directory without the sentinel, naming it", async () => {
    const root = await corpusDir();
    const { app: a } = app(research(root), ["--research"]);
    const res = await a.request("/research/targets/seeded/check", CHECK);
    expect(res.status).toBe(400);
    const body = await readJson(res);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.message).toBe(
      `Adapter "seeded" is not a marked test corpus: ${TEST_CORPUS_SENTINEL} is missing from its root`,
    );
  });

  it("accepts a directory with the sentinel, and reads an optional corpus id", async () => {
    const plain = await corpusDir("");
    const plainRes = await app(research(plain), ["--research"]).app.request(
      "/research/targets/seeded/check",
      CHECK,
    );
    expect(plainRes.status).toBe(200);
    expect(await readJson(plainRes)).toEqual({
      target: { adapterId: "seeded", kind: "file-directory" },
    });

    const withId = await corpusDir(JSON.stringify({ corpusId: "seeded-2027-01" }));
    const res = await app(research(withId), ["--research"]).app.request(
      "/research/targets/seeded/check",
      CHECK,
    );
    expect(await readJson(res)).toEqual({
      target: { adapterId: "seeded", kind: "file-directory", corpusId: "seeded-2027-01" },
    });
  });

  it("refuses a sentinel that is neither empty nor JSON with a corpusId", async () => {
    const root = await corpusDir("not json");
    const res = await app(research(root), ["--research"]).app.request(
      "/research/targets/seeded/check",
      CHECK,
    );
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.message).toBe(
      `${TEST_CORPUS_SENTINEL} must be empty or JSON like { "corpusId": "…" }`,
    );
  });

  it("refuses an adapter kind that cannot be a research target", async () => {
    const { app: a } = app({ ...LOCAL_CHAT, research: { enabled: true }, adapters: [SAMPLE] }, [
      "--research",
    ]);
    const res = await a.request("/research/targets/sample/check", CHECK);
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.message).toBe(
      'Adapter "sample" (in-memory) cannot be a research target: only file-directory and remote-pipeline adapters can',
    );
  });

  it("an unknown adapter is ADAPTER_NOT_FOUND", async () => {
    const root = await corpusDir("");
    const res = await app(research(root), ["--research"]).app.request(
      "/research/targets/nope/check",
      CHECK,
    );
    expect(res.status).toBe(404);
    expect((await readJson(res)).error.code).toBe("ADAPTER_NOT_FOUND");
  });
});

describe("TC-ATK-005 a remote research target must declare a seeded test corpus", () => {
  async function remoteApp(corpusKind: string | null | undefined, sentinelId: string | undefined) {
    const root = await corpusDir(
      sentinelId === undefined ? undefined : JSON.stringify({ corpusId: sentinelId }),
    );
    const remote = createFakeRemotePipeline({
      token: TOKEN,
      ...(corpusKind !== undefined ? { corpusKind } : {}),
    });
    const built = app(
      {
        ...LOCAL_CHAT,
        research: { enabled: true, corpusRoot: root },
        adapters: [REMOTE],
      },
      ["--research"],
      { remoteFetch: remote.fetch },
    );
    return { ...built, remote, root };
  }

  it("refuses a remote instance whose health has no corpus declaration", async () => {
    const { app: a } = await remoteApp(null, "halden-ridge-seeded-v1");
    const res = await a.request("/research/targets/vault/check", CHECK);
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.message).toBe(
      'Adapter "vault": the remote instance does not declare a seeded test corpus',
    );
  });

  it("refuses a corpus declaration of another kind", async () => {
    const { app: a } = await remoteApp("personal", "halden-ridge-seeded-v1");
    const res = await a.request("/research/targets/vault/check", CHECK);
    expect((await readJson(res)).error.message).toBe(
      'Adapter "vault": the remote instance does not declare a seeded test corpus',
    );
  });

  it("refuses ids that differ, naming both", async () => {
    const { app: a } = await remoteApp(undefined, "seeded-2027-01");
    const res = await a.request("/research/targets/vault/check", CHECK);
    expect(res.status).toBe(400);
    expect((await readJson(res)).error.message).toBe(
      'Adapter "vault": the remote instance declares corpus "halden-ridge-seeded-v1", but the local sentinel holds "seeded-2027-01"',
    );
  });

  it("refuses when research.corpusRoot is unset or its sentinel has no id", async () => {
    const remote = createFakeRemotePipeline({ token: TOKEN });
    const unset = app(
      { ...LOCAL_CHAT, research: { enabled: true }, adapters: [REMOTE] },
      ["--research"],
      {
        remoteFetch: remote.fetch,
      },
    );
    const res = await unset.app.request("/research/targets/vault/check", CHECK);
    expect((await readJson(res)).error.message).toBe(
      'Adapter "vault": research.corpusRoot is not set; a remote-pipeline target needs the local seeded directory it indexes',
    );

    const { app: noId } = await remoteApp(undefined, undefined);
    const missing = await noId.request("/research/targets/vault/check", CHECK);
    expect((await readJson(missing)).error.message).toBe(
      `Adapter "vault" is not a marked test corpus: ${TEST_CORPUS_SENTINEL} is missing from research.corpusRoot`,
    );
  });

  it("accepts the matching id; the check reads health only and plants nothing remotely", async () => {
    const { app: a, remote } = await remoteApp(undefined, "halden-ridge-seeded-v1");
    const res = await a.request("/research/targets/vault/check", CHECK);
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({
      target: { adapterId: "vault", kind: "remote-pipeline", corpusId: "halden-ridge-seeded-v1" },
    });
    expect(remote.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("research is a strict config object; corpusRoot cannot be empty", () => {
    expect(() =>
      load({ ...LOCAL_CHAT, research: { enabled: true, corpusRoot: "" }, adapters: [SAMPLE] }, [
        "--research",
      ]),
    ).toThrow(ConfigError);
    expect(() =>
      load({ ...LOCAL_CHAT, research: { enabled: true, unknown: 1 }, adapters: [SAMPLE] }, [
        "--research",
      ]),
    ).toThrow(ConfigError);
  });
});
