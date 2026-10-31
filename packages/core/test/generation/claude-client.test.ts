import { GenerationError } from "@rpi/shared";
import {
  claudeErrorResponse,
  claudeFixtureFetch,
  claudeStreamResponse,
  hangUntilAborted,
} from "@rpi/testing";
import { describe, expect, it, vi } from "vitest";
import { ClaudeClient, createRecordingFetch } from "../../src";
import type { RecordedExchange } from "../../src";

const input = {
  system:
    "You are a helpful assistant.\n<context>\n[Source: a.md]\nRefunds within 30 days.\n</context>",
  user: "What is the refund window?",
  model: "claude-sonnet-5-5",
  maxTokens: 512,
};

const client = (
  fetch: typeof globalThis.fetch,
  extra: Partial<ConstructorParameters<typeof ClaudeClient>[0]> = {},
) => new ClaudeClient({ apiKey: "sk-ant-test", fetch, ...extra });

describe("TC-GEN-001 Claude request matches prompt builder output", () => {
  it("sends system and user content verbatim", async () => {
    const { fetch, requests } = claudeFixtureFetch(claudeStreamResponse({ deltas: ["30 days."] }));
    await client(fetch).generate(input);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toMatch(/\/v1\/messages$/);
    expect(requests[0]!.body).toMatchObject({
      system: input.system,
      messages: [{ role: "user", content: input.user }],
      model: "claude-sonnet-5-5",
      max_tokens: 512,
      stream: true,
    });
  });
});

describe("TC-GEN-002 streaming assembly and usage capture", () => {
  it("concatenates deltas and captures usage, stop reason and model", async () => {
    const deltas = Array.from({ length: 12 }, (_, i) => `part${i} `);
    const { fetch } = claudeFixtureFetch(
      claudeStreamResponse({
        deltas,
        model: "claude-sonnet-5-5",
        inputTokens: 321,
        outputTokens: 45,
      }),
    );
    const onDelta = vi.fn();
    const result = await client(fetch).generate({ ...input, onDelta });
    expect(result).toMatchObject({
      text: deltas.join(""),
      model: "claude-sonnet-5-5",
      inputTokens: 321,
      outputTokens: 45,
      stopReason: "end_turn",
      warnings: [],
    });
    expect(onDelta).toHaveBeenCalledTimes(12);
    expect(onDelta.mock.calls.map((c) => c[0]).join("")).toBe(result.text);
  });
});

describe("TC-GEN-003 fixture recorder strips credentials", () => {
  it("records request and response bodies without headers or keys", async () => {
    const canary = "sk-ant-CANARY-7f3e9";
    const { fetch } = claudeFixtureFetch(claudeStreamResponse({ deltas: ["ok"] }));
    const recorded: RecordedExchange[] = [];
    await new ClaudeClient({
      apiKey: canary,
      fetch: createRecordingFetch(fetch, (e) => recorded.push(e)),
    }).generate(input);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.request.body).toMatchObject({ system: input.system });
    expect(recorded[0]!.response.body).toContain("message_stop");
    const serialised = JSON.stringify(recorded);
    expect(serialised).not.toContain(canary);
    expect(serialised.toLowerCase()).not.toContain("x-api-key");
  });
});

describe("TC-GEN-004 generation timeout surfaces UPSTREAM_TIMEOUT", () => {
  it("aborts the request after timeoutMs", async () => {
    const { fetch } = claudeFixtureFetch(hangUntilAborted);
    const error = await client(fetch, { timeoutMs: 30, maxRetries: 0 })
      .generate(input)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationError);
    expect(error).toMatchObject({
      code: "UPSTREAM_TIMEOUT",
      message: expect.stringMatching(/timed out after 30 ms/),
    });
  });

  it("honours a caller abort signal", async () => {
    const { fetch } = claudeFixtureFetch(hangUntilAborted);
    const controller = new AbortController();
    const pending = client(fetch, { maxRetries: 0 }).generate({
      ...input,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: "GENERATION_FAILED",
      message: expect.stringMatching(/cancel/i),
    });
  });
});

describe("TC-GEN-005 rate limit and overload are retried, then classified", () => {
  const fast = { "retry-after-ms": "1" };

  it("succeeds after one 429", async () => {
    const { fetch, requests } = claudeFixtureFetch(
      claudeErrorResponse(429, "rate_limit_error", "slow down", fast),
      claudeStreamResponse({ deltas: ["ok"] }),
    );
    await expect(client(fetch, { maxRetries: 2 }).generate(input)).resolves.toMatchObject({
      text: "ok",
    });
    expect(requests).toHaveLength(2);
  });

  it("returns RATE_LIMITED after repeated 529 overloads", async () => {
    const { fetch, requests } = claudeFixtureFetch(
      claudeErrorResponse(529, "overloaded_error", "Overloaded", fast),
    );
    const error = await client(fetch, { maxRetries: 2 })
      .generate(input)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "RATE_LIMITED",
      message: expect.stringMatching(/overloaded/i),
    });
    expect(requests).toHaveLength(3);
  });

  it("maps 401 to GENERATION_FAILED with an API key hint", async () => {
    const { fetch } = claudeFixtureFetch(
      claudeErrorResponse(401, "authentication_error", "invalid x-api-key"),
    );
    await expect(client(fetch).generate(input)).rejects.toMatchObject({
      code: "GENERATION_FAILED",
      hint: expect.stringMatching(/ANTHROPIC_API_KEY/),
    });
  });

  it("maps a 400 to GENERATION_FAILED including Claude's message", async () => {
    const { fetch } = claudeFixtureFetch(
      claudeErrorResponse(400, "invalid_request_error", "model: not found"),
    );
    await expect(client(fetch).generate(input)).rejects.toMatchObject({
      code: "GENERATION_FAILED",
      message: expect.stringMatching(/400.*model: not found/),
    });
  });
});

describe("TC-GEN-006 missing API key", () => {
  it("fails with GENERATION_FAILED and a setup hint, without calling the API", async () => {
    const { fetch, requests } = claudeFixtureFetch(claudeStreamResponse({ deltas: ["x"] }));
    const error = await new ClaudeClient({ fetch }).generate(input).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "GENERATION_FAILED",
      hint: expect.stringMatching(/ANTHROPIC_API_KEY/),
    });
    expect(requests).toHaveLength(0);
    expect(new ClaudeClient({ fetch }).configured).toBe(false);
  });
});

describe("TC-GEN-007 max_tokens stop reason produces a truncation warning", () => {
  it("warns that the response was truncated", async () => {
    const { fetch } = claudeFixtureFetch(
      claudeStreamResponse({ deltas: ["The refund window is"], stopReason: "max_tokens" }),
    );
    const result = await client(fetch).generate(input);
    expect(result.stopReason).toBe("max_tokens");
    expect(result.warnings).toEqual(["Response truncated at maxTokens (512)."]);
  });
});
