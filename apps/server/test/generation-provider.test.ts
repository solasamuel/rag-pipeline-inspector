import { InspectionPayloadSchema } from "@rpi/shared";
import { describe, expect, it } from "vitest";
import { postJson, readJson, testApp } from "./helpers";

describe("TC-LGN-003 every run records its generation provider", () => {
  it("records the Claude provider for a bare model id", async () => {
    const { app, config } = testApp();
    const res = await app.request("/query", postJson({ query: "q?", adapterId: "sample" }));
    expect(res.status).toBe(200);
    const payload = InspectionPayloadSchema.parse(await readJson(res));
    expect(payload.request.model).toBe(config.model);
    expect(payload.metadata.generation).toEqual({
      providerId: `claude:${config.model}`,
      endpointClass: "public",
    });
  });

  it("records the requested Claude model", async () => {
    const { app } = testApp();
    const payload = await readJson(
      await app.request(
        "/query",
        postJson({ query: "q?", adapterId: "sample", model: "claude-opus-5-5" }),
      ),
    );
    expect(payload.metadata.generation.providerId).toBe("claude:claude-opus-5-5");
  });
});

describe("TC-LGN-026 /config/defaults lists the providers a compare side can pick", () => {
  it("lists the default provider id and Claude", async () => {
    const { app } = testApp();
    const body = await readJson(await app.request("/config/defaults"));
    expect(body.providers).toEqual(["claude:claude-sonnet-5-5"]);
  });

  it("lists the configured openai-chat provider and Claude when generation is local", async () => {
    const { app } = testApp(
      {},
      {
        model: "openai-chat:qwen3.5-4b",
        generationProviders: { "openai-chat": { baseURL: "http://127.0.0.1:7070/v1" } },
      },
    );
    const body = await readJson(await app.request("/config/defaults"));
    expect(body.providers).toEqual(["openai-chat:qwen3.5-4b", "claude:claude-sonnet-5-5"]);
  });

  it("leaves Claude out under local-only mode", async () => {
    const { app } = testApp(
      { RPI_LOCAL_ONLY: "1" },
      {
        model: "openai-chat:qwen3.5-4b",
        generationProviders: { "openai-chat": { baseURL: "http://127.0.0.1:7070/v1" } },
      },
    );
    const body = await readJson(await app.request("/config/defaults"));
    expect(body.providers).toEqual(["openai-chat:qwen3.5-4b"]);
  });
});
