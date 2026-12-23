import { afterEach, describe, expect, it } from "vitest";
import { createFakeOpenAiChat } from "../src";
import type { FakeOpenAiChat } from "../src";

const chatBody = {
  model: "qwen3.5-4b",
  messages: [
    { role: "system", content: "Answer from the context." },
    { role: "user", content: "<context>…</context>\n\nWhen is the dome flat taken?" },
  ],
  max_tokens: 64,
  stream: true,
};

const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** The data lines of an SSE body, in order. */
const dataLines = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length));

let fake: FakeOpenAiChat | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe("TC-LGN-027 fake chat server answers chat, tokenize and props offline", () => {
  it("streams deterministic chat completion chunks with usage over loopback", async () => {
    fake = createFakeOpenAiChat({
      script: {
        deltas: ["Dome flats ", "are taken at dusk."],
        usage: { prompt: 41, completion: 9 },
      },
    });
    const base = await fake.listen();
    expect(new URL(base).hostname).toBe("127.0.0.1");

    const first = await (await fetch(`${base}/v1/chat/completions`, post(chatBody))).text();
    const second = await (await fetch(`${base}/v1/chat/completions`, post(chatBody))).text();
    expect(second).toBe(first);

    const lines = dataLines(first);
    expect(lines.at(-1)).toBe("[DONE]");
    const chunks = lines.slice(0, -1).map((line) => JSON.parse(line));
    expect(chunks.every((c) => c.object === "chat.completion.chunk")).toBe(true);
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe(
      "Dome flats are taken at dusk.",
    );
    const last = chunks.at(-1);
    expect(last.choices[0].finish_reason).toBe("stop");
    expect(last.usage).toEqual({ prompt_tokens: 41, completion_tokens: 9, total_tokens: 50 });
    expect(last.timings).toBeUndefined();

    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/chat/completions",
      body: chatBody,
    });
  });

  it("adds llama.cpp timings, a finish reason and no usage when scripted", async () => {
    fake = createFakeOpenAiChat({
      script: {
        deltas: ["cut"],
        finishReason: "length",
        usage: null,
        timings: { prompt_per_second: 21.5, predicted_per_second: 3.2 },
      },
    });
    const text = await (await fake.fetch("http://fake/v1/chat/completions", post(chatBody))).text();
    const last = JSON.parse(dataLines(text).at(-2)!);
    expect(last.choices[0].finish_reason).toBe("length");
    expect(last.usage).toBeUndefined();
    expect(last.timings).toEqual({ prompt_per_second: 21.5, predicted_per_second: 3.2 });
  });

  it("answers a json_schema request with the scripted structured output", async () => {
    fake = createFakeOpenAiChat({ script: { structured: { attributions: [] } } });
    const res = await fake.fetch(
      "http://fake/v1/chat/completions",
      post({
        ...chatBody,
        stream: false,
        response_format: {
          type: "json_schema",
          json_schema: { name: "record_attributions", schema: { type: "object" } },
        },
      }),
    );
    const body = (await res.json()) as {
      object: string;
      choices: { message: { content: string } }[];
    };
    expect(body.object).toBe("chat.completion");
    expect(JSON.parse(body.choices[0]!.message.content)).toEqual({ attributions: [] });
  });

  it("answers /tokenize with one id per token and /props with n_ctx", async () => {
    fake = createFakeOpenAiChat({ nCtx: 8192 });
    const base = await fake.listen();
    const tokens = (await (
      await fetch(`${base}/tokenize`, post({ content: "one two three", with_pieces: false }))
    ).json()) as { tokens: unknown[] };
    expect(tokens.tokens).toHaveLength(3);
    expect(tokens.tokens.every((t: unknown) => Number.isInteger(t))).toBe(true);
    const props = (await (await fetch(`${base}/props`)).json()) as {
      default_generation_settings: { n_ctx: number };
    };
    expect(props.default_generation_settings.n_ctx).toBe(8192);
  });

  it("can leave /tokenize and /props out, as servers without them do", async () => {
    fake = createFakeOpenAiChat({ tokenize: false, nCtx: null });
    expect((await fake.fetch("http://fake/tokenize", post({ content: "x" }))).status).toBe(404);
    expect((await fake.fetch("http://fake/props")).status).toBe(404);
  });

  it("splits the stream at any byte boundary when asked", async () => {
    fake = createFakeOpenAiChat({ script: { deltas: ["ab", "cd"] }, chunkBytes: 7 });
    const res = await fake.fetch("http://fake/v1/chat/completions", post(chatBody));
    const pieces: string[] = [];
    const decoder = new TextDecoder();
    for await (const piece of res.body!) pieces.push(decoder.decode(piece));
    expect(pieces.length).toBeGreaterThan(5);
    expect(pieces.slice(0, -1).every((p) => p.length === 7)).toBe(true);
  });

  it("scripts 429, 500, a redirect, a hang and a refused connection", async () => {
    fake = createFakeOpenAiChat();
    const url = "http://fake/v1/chat/completions";

    fake.setFault({ kind: "status", status: 429 });
    const limited = await fake.fetch(url, post(chatBody));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("5");

    fake.setFault({ kind: "status", status: 500, body: "x".repeat(500) });
    const failed = await fake.fetch(url, post(chatBody));
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe("x".repeat(500));

    fake.setFault({ kind: "redirect", location: "http://elsewhere.example/v1" });
    const moved = await fake.fetch(url, { ...post(chatBody), redirect: "manual" });
    expect(moved.status).toBe(302);

    fake.setFault({ kind: "hang" });
    const controller = new AbortController();
    const hung = fake.fetch(url, { ...post(chatBody), signal: controller.signal });
    controller.abort();
    await expect(hung).rejects.toThrow();
    expect(fake.requests.at(-1)!.aborted).toBe(true);

    fake.setFault({ kind: "refused" });
    const refused = await fake.fetch(url, post(chatBody)).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as TypeError & { cause?: { code?: string } }).cause?.code).toBe("ECONNREFUSED");
  });
});

describe("TC-LGN-028 provider tests stay within the network guard", () => {
  it("allows the fake on 127.0.0.1", async () => {
    fake = createFakeOpenAiChat({ nCtx: 4096 });
    const base = await fake.listen();
    expect((await fetch(`${base}/props`)).status).toBe(200);
  });

  it("blocks a non-loopback chat endpoint", async () => {
    await expect(
      fetch("http://192.168.1.20:7070/v1/chat/completions", post(chatBody)),
    ).rejects.toThrow(/network access is blocked in tests/i);
  });
});
