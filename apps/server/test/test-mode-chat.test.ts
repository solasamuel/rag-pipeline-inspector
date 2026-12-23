import { describe, expect, it } from "vitest";
import { postJson, readJson, testApp } from "./helpers";

const LOCAL = {
  model: "openai-chat:test-model",
  generationProviders: {
    "openai-chat": { baseURL: "http://127.0.0.1:7070/v1", contextWindow: 100 },
  },
};
const QUERY = "What value of the Hubble constant should I use?";

describe("TC-LGN-030 test mode serves an openai-chat provider through the in-process fake", () => {
  it("streams the fake's answer with the window from its /props", async () => {
    const { app } = testApp({}, LOCAL);
    const payload = await readJson(
      await app.request("/query", postJson({ query: QUERY, adapterId: "sample" })),
    );
    expect(payload.response.error).toBeUndefined();
    expect(payload.response.text).toBe("This answer comes from the local test model.");
    expect(payload.metadata.generation).toMatchObject({
      providerId: "openai-chat:test-model",
      endpointClass: "loopback",
      contextWindow: { tokens: 100, source: "props" },
      promptTokens: { source: "provider-tokeniser", exact: false },
    });
  });

  it("refuses a lowered-threshold prompt over the window, with chunks and prompt still returned", async () => {
    const { app } = testApp({}, LOCAL);
    const payload = await readJson(
      await app.request("/query", postJson({ query: QUERY, adapterId: "sample", threshold: 0.5 })),
    );
    expect(payload.response.error).toMatchObject({ code: "GENERATION_FAILED" });
    expect(payload.response.error.message).toMatch(/over the 100-token context window/);
    expect(payload.prompt.includedChunkIds.length).toBeGreaterThan(0);
  });
});

describe("TC-LGN-029 /config/defaults reports local-only mode for the indicator", () => {
  it("reports localOnly", async () => {
    expect(
      (await readJson(await testApp({}, LOCAL).app.request("/config/defaults"))).localOnly,
    ).toBe(false);
    const { app } = testApp({ RPI_LOCAL_ONLY: "1" }, LOCAL);
    expect((await readJson(await app.request("/config/defaults"))).localOnly).toBe(true);
  });
});
