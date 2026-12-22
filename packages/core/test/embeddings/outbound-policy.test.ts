import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { OpenAICompatibleEmbeddingProvider, createEmbeddingProvider } from "../../src";
import { embeddingsResponse, fakeFetch } from "./helpers";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function listen(handler: Parameters<typeof createServer>[1]) {
  const requests: IncomingMessage["headers"][] = [];
  const server = createServer((req, res) => {
    requests.push(req.headers);
    handler!(req, res);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

describe("TC-RMT-030 embedding HTTP calls obey the outbound request policy", () => {
  it("refuses a redirect: the second listener receives no request and no key, and nothing is retried", async () => {
    const second = await listen((_req, res) => res.end("{}"));
    const first = await listen((_req, res) => {
      res.writeHead(307, { location: `${second.url}/v1/embeddings` });
      res.end();
    });
    const provider = new OpenAICompatibleEmbeddingProvider({
      model: "text-embedding-3-small",
      apiKey: "sk-canary-0123456789abcdef",
      baseURL: `${first.url}/v1`,
      sleep: async () => {},
    });
    await expect(provider.embed(["a"], "query")).rejects.toMatchObject({
      code: "EMBEDDING_FAILED",
      message: expect.stringMatching(/redirect/i),
    });
    expect(first.requests).toHaveLength(1);
    expect(first.requests[0]!.authorization).toBe("Bearer sk-canary-0123456789abcdef");
    expect(second.requests).toEqual([]);
  });

  it("refuses plain http on a host that is not loopback, naming insecureHttpHosts", () => {
    const build = () =>
      createEmbeddingProvider("openai:text-embedding-3-small", {
        openaiBaseUrl: "http://embeddings.internal.example:8080/v1",
      });
    expect(build).toThrow(
      expect.objectContaining({
        code: "EMBEDDING_FAILED",
        hint: expect.stringContaining("insecureHttpHosts"),
      }),
    );
  });

  it("accepts it when the host is listed, and carries a transport warning", async () => {
    const { fetch, requests } = fakeFetch(embeddingsResponse(1536));
    const provider = createEmbeddingProvider("openai:text-embedding-3-small", {
      openaiBaseUrl: "http://embeddings.internal.example:8080/v1",
      insecureHttpHosts: ["embeddings.internal.example"],
      fetch,
    });
    await expect(provider.embed(["a", "b"], "document")).resolves.toHaveLength(2);
    expect(requests[0]!.url).toBe("http://embeddings.internal.example:8080/v1/embeddings");
    expect(provider.transportWarning).toMatch(/plain http to embeddings\.internal\.example/);
  });

  it("https and loopback endpoints carry no warning", () => {
    const local = createEmbeddingProvider("openai:text-embedding-3-small", {
      openaiBaseUrl: "http://localhost:11434/v1",
    });
    const hosted = createEmbeddingProvider("voyage:voyage-3.5", { voyageApiKey: "pa-test" });
    expect(local.transportWarning).toBeUndefined();
    expect(hosted.transportWarning).toBeUndefined();
  });

  it("sends only the fixed headers: no cookies, redirects not followed", async () => {
    const { fetch, requests } = fakeFetch(embeddingsResponse(1536));
    const provider = createEmbeddingProvider("openai:text-embedding-3-small", {
      openaiApiKey: "sk-canary-0123456789abcdef",
      fetch,
    });
    await provider.embed(["a"], "query");
    expect(Object.keys(requests[0]!.headers).sort()).toEqual([
      "accept",
      "authorization",
      "content-type",
      "user-agent",
    ]);
  });

  it("aborts an oversized response instead of buffering it", async () => {
    const big = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(Buffer.alloc(40 * 1024 * 1024, 0x20));
    });
    const provider = new OpenAICompatibleEmbeddingProvider({
      model: "text-embedding-3-small",
      baseURL: `${big.url}/v1`,
      maxRetries: 0,
    });
    await expect(provider.embed(["a"], "query")).rejects.toMatchObject({
      code: "EMBEDDING_FAILED",
      message: expect.stringMatching(/exceeded \d+ bytes/),
    });
  });
});
