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
