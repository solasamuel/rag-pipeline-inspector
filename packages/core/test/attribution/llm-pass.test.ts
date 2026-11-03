import { GenerationError, segmentSentences } from "@rpi/shared";
import type { AttributionOptions } from "@rpi/shared";
import { claudeErrorResponse, claudeFixtureFetch, claudeToolResponse } from "@rpi/testing";
import { describe, expect, it, vi } from "vitest";
import {
  ClaudeClient,
  RECORD_ATTRIBUTIONS_TOOL,
  attributeResponse,
  parseAttributionOutput,
} from "../../src";
import type { AttributeInput, ToolCaller } from "../../src";

const chunks = [
  {
    id: "c1",
    source: "policies/returns.md",
    text: "Returns are accepted within 30 days of delivery.",
    score: 0.9,
  },
  {
    id: "c2",
    source: "policies/shipping.md",
    text: "Express shipping delivers the next working day.",
    score: 0.8,
  },
  {
    id: "c3",
    source: "help/payments.md",
    text: "We accept Visa, Mastercard and PayPal.",
    score: 0.75,
  },
];

/** Ten sentences; the first `quoted` copy a chunk verbatim, the rest are general knowledge. */
function response(quoted: number) {
  return Array.from({ length: 10 }, (_, i) =>
    i < quoted
      ? "Returns are accepted within 30 days of delivery."
      : `Sentence number ${i} is general.`,
  ).join(" ");
}

const toolAnswer = (entries: { sentence: number; chunk: number; confidence: string }[]) => ({
  toolInput: { attributions: entries },
  stopReason: "tool_use",
});

function input(overrides: Partial<AttributeInput> = {}): AttributeInput {
  return {
    text: response(4),
    chunks,
    options: { enabled: true, llmPass: "auto" },
    model: "claude-haiku-5-5",
    ...overrides,
  };
}

const callerAnswering = (...answers: (Awaited<ReturnType<ToolCaller["callTool"]>> | Error)[]) => {
  let call = 0;
  return {
    callTool: vi.fn(async () => {
      const answer = answers[Math.min(call++, answers.length - 1)]!;
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
};

const allNone = (n: number) =>
  toolAnswer(
    Array.from({ length: n }, (_, i) => ({ sentence: i + 1, chunk: 0, confidence: "high" })),
  );

describe("TC-ATT-006 LLM pass trigger rules", () => {
  const run = async (llmPass: AttributionOptions["llmPass"], quoted: number) => {
    const caller = callerAnswering(allNone(10));
    const result = await attributeResponse(
      input({ text: response(quoted), options: { enabled: true, llmPass }, caller }),
    );
    return { called: caller.callTool.mock.calls.length > 0, result };
  };

  it("auto with 6/10 quoted: not called", async () => {
    const { called, result } = await run("auto", 6);
    expect(called).toBe(false);
    expect(result.status).toBe("complete");
  });

  it("auto with 4/10 quoted: called", async () => {
    expect((await run("auto", 4)).called).toBe(true);
  });

  it("always with 10/10 quoted: called", async () => {
    expect((await run("always", 10)).called).toBe(true);
  });

  it("never with 0/10 quoted: not called, status partial", async () => {
    const { called, result } = await run("never", 0);
    expect(called).toBe(false);
    expect(result.status).toBe("partial");
    expect(result.attribution).toHaveLength(10);
  });

  it("disabled: skipped with no attributions", async () => {
    const caller = callerAnswering(allNone(10));
    const result = await attributeResponse(
      input({ options: { enabled: false, llmPass: "always" }, caller }),
    );
    expect(result).toMatchObject({ status: "skipped", attribution: [] });
    expect(caller.callTool).not.toHaveBeenCalled();
  });
});

describe("TC-ATT-007 LLM pass request: numbered chunks and sentences, strict tool, no sampling params", () => {
  it("sends the attribution model a numbered prompt and the record_attributions tool", async () => {
    const text = "One. Two. Three. Four. Five.";
    const { fetch, requests } = claudeFixtureFetch(
      claudeToolResponse("record_attributions", {
        attributions: [1, 2, 3, 4, 5].map((s) => ({ sentence: s, chunk: 0, confidence: "low" })),
      }),
    );
    const caller = new ClaudeClient({ apiKey: "sk-ant-test", fetch });
    const result = await attributeResponse(
      input({ text, options: { enabled: true, llmPass: "always" }, caller }),
    );
    expect(result.status).toBe("complete");

    expect(requests).toHaveLength(1);
    const body = requests[0]!.body as {
      model: string;
      system: string;
      messages: { content: string }[];
      tools: unknown[];
      tool_choice: unknown;
      max_tokens: number;
    };
    expect(body.model).toBe("claude-haiku-5-5");
    const user: string = body.messages[0]!.content;
    for (const n of [1, 2, 3]) expect(user).toContain(`[${n}] (source: ${chunks[n - 1]!.source})`);
    for (const n of [1, 2, 3, 4, 5]) expect(user).toMatch(new RegExp(`^S${n}: `, "m"));
    expect(user).not.toContain("[4]");
    expect(body.system).toMatch(/record_attributions/);

    expect(body.tools).toEqual([{ ...RECORD_ATTRIBUTIONS_TOOL, strict: true }]);
    expect(RECORD_ATTRIBUTIONS_TOOL.input_schema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
    // Forced tool_choice is rejected by some current models, and sampling parameters by others.
    expect(body.tool_choice).toEqual({ type: "auto" });
    expect(body).not.toHaveProperty("temperature");
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
  });
});

describe("TC-ATT-008 LLM pass output validation and sanitisation", () => {
  const parse = (attributions: unknown[]) => parseAttributionOutput({ attributions }, 3, 3);

  it("maps 1-based tool indices to 0-based, chunk 0 and out-of-range chunks to null", () => {
    expect(
      parse([
        { sentence: 1, chunk: 2, confidence: "high" },
        { sentence: 2, chunk: 99, confidence: "medium" },
        { sentence: 3, chunk: 0, confidence: "low" },
      ]),
    ).toEqual([
      { sentenceIndex: 0, chunkIndex: 1, confidence: 0.9 },
      { sentenceIndex: 1, chunkIndex: null, confidence: 0.6 },
      { sentenceIndex: 2, chunkIndex: null, confidence: 0.3 },
    ]);
  });

  it("drops unknown and duplicate sentence indices", () => {
    expect(
      parse([
        { sentence: 42, chunk: 1, confidence: "high" },
        { sentence: 0, chunk: 1, confidence: "high" },
        { sentence: 2, chunk: 1, confidence: "high" },
        { sentence: 2, chunk: 3, confidence: "high" },
      ]),
    ).toEqual([{ sentenceIndex: 1, chunkIndex: 0, confidence: 0.9 }]);
  });

  it("rejects invalid confidence and string indices (no coercion)", () => {
    expect(() => parse([{ sentence: 1, chunk: 1, confidence: "very high" }])).toThrow();
    expect(() => parse([{ sentence: 1, chunk: "2", confidence: "high" }])).toThrow();
    expect(() => parseAttributionOutput(undefined, 3, 3)).toThrow();
  });
});

describe("TC-ATT-009 malformed LLM output retried once then degrades", () => {
  const text = response(2); // 2/10 quoted, so auto runs the Claude pass

  it("uses the second response when the first has no tool call", async () => {
    const caller = callerAnswering(
      { toolInput: undefined, stopReason: "end_turn" },
      toolAnswer([{ sentence: 3, chunk: 3, confidence: "medium" }]),
    );
    const result = await attributeResponse(input({ text, caller }));
    expect(caller.callTool).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("complete");
    expect(result.attribution[2]).toMatchObject({ chunkId: "c3", method: "llm", confidence: 0.6 });
    expect(result.attribution[0]).toMatchObject({ chunkId: "c1", method: "substring" });
  });

  it("degrades to partial with pass-1 results and a warning when both responses are malformed", async () => {
    const bad = toolAnswer([{ sentence: 1, chunk: 1, confidence: "very high" }]);
    const caller = callerAnswering(bad, bad, allNone(10));
    const result = await attributeResponse(input({ text, caller }));
    expect(caller.callTool).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("partial");
    expect(result.attribution.filter((a) => a.method === "substring")).toHaveLength(2);
    expect(result.attribution.some((a) => a.method === "llm")).toBe(false);
    expect(result.warnings.join(" ")).toMatch(/Claude attribution pass failed.*direct quotes only/);
  });

  it("degrades without retrying when the call itself fails", async () => {
    const caller = callerAnswering(
      new GenerationError("GENERATION_FAILED", "Could not reach the Claude API"),
    );
    const result = await attributeResponse(input({ text, caller }));
    expect(caller.callTool).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/Could not reach the Claude API/);

    const none = await attributeResponse(input({ text: response(0), caller }));
    expect(none.status).toBe("failed");
  });

  it("reports the Claude pass as unavailable without a caller", async () => {
    const result = await attributeResponse(input({ text }));
    expect(result.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/unavailable/);
  });

  it("maps a real API error through the client", async () => {
    const { fetch } = claudeFixtureFetch(
      claudeErrorResponse(400, "invalid_request_error", "bad request"),
    );
    const caller = new ClaudeClient({ apiKey: "sk-ant-test", fetch, maxRetries: 0 });
    const result = await attributeResponse(input({ text, caller }));
    expect(result.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/Claude API error 400: bad request/);
  });
});

describe("segmentation feeds the passes", () => {
  it("attributes every sentence of the response exactly once", async () => {
    const text = response(4);
    const result = await attributeResponse(input({ text, caller: callerAnswering(allNone(10)) }));
    expect(result.attribution.map((a) => [a.start, a.end])).toEqual(
      segmentSentences(text).map((s) => [s.start, s.end]),
    );
  });
});

describe("TC-ATT-006 no injected chunks", () => {
  it("skips the Claude pass and marks every sentence as model knowledge", async () => {
    const caller = callerAnswering(allNone(10));
    const result = await attributeResponse(
      input({ chunks: [], options: { enabled: true, llmPass: "always" }, caller }),
    );
    expect(caller.callTool).not.toHaveBeenCalled();
    expect(result.status).toBe("complete");
    expect(result.attribution.every((a) => a.chunkId === null)).toBe(true);
  });
});
