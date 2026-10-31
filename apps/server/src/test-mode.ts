import { claudeStreamResponse } from "@rpi/testing";

const SOURCE_BLOCK = /\[Source: ([^\]]+)\][^\n]*\n([^\n]+)/;

/**
 * RPI_TEST_MODE Claude transport: a deterministic answer that quotes the first injected chunk,
 * so end-to-end tests run offline and without an API key.
 */
export function createTestModeClaudeFetch(): typeof globalThis.fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      system: string;
      messages: { content: string }[];
      model: string;
    };
    const prompt = `${body.system}\n${body.messages[0]?.content ?? ""}`;
    const match = SOURCE_BLOCK.exec(prompt);
    const sentence = match?.[2]?.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? match?.[2];
    const answer = match
      ? `According to ${match[1]}, ${sentence}`
      : "I could not find the answer in the provided context.";
    return claudeStreamResponse({
      deltas: answer.split(/(?<= )/),
      model: body.model,
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: Math.ceil(answer.length / 4),
    });
  }) as typeof globalThis.fetch;
}
