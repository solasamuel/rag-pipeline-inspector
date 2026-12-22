import { claudeStreamResponse, claudeToolResponse } from "@rpi/testing";

/**
 * In test mode every remote-pipeline adapter is served in-process by the seeded fake (§18.14),
 * which accepts this token; it guards nothing real.
 */
export const TEST_MODE_REMOTE_TOKEN = "test-mode-remote-pipeline-token";

const SOURCE_BLOCK = /\[Source: ([^\]]+)\][^\n]*\n([^\n]+)/;

/** Test mode answers this query from "model knowledge", ignoring the relevant chunk it retrieves. */
export const UNGROUNDED_QUERY = "What causes the redshift of distant galaxies?";
const UNGROUNDED_ANSWER =
  "Distant galaxies look redder for many possible reasons. One old idea is that light slowly loses energy on long journeys. Astronomers still debate the question.";

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);

/** Stand-in for the Claude attribution pass: a chunk counts when it shares most of a sentence's words. */
function attributeOffline(user: string) {
  const chunks = [...user.matchAll(/^\[(\d+)\] \(source: [^)]*\)\n(.*)$/gm)].map((m) => ({
    n: Number(m[1]),
    words: words(m[2]!),
  }));
  const attributions = [...user.matchAll(/^S(\d+): (.*)$/gm)].map((m) => {
    const sentence = [...words(m[2]!)];
    let best = { chunk: 0, overlap: 0 };
    for (const chunk of chunks) {
      const overlap = sentence.filter((w) => chunk.words.has(w)).length / (sentence.length || 1);
      if (overlap > best.overlap) best = { chunk: chunk.n, overlap };
    }
    return best.overlap >= 0.6
      ? { sentence: Number(m[1]), chunk: best.chunk, confidence: "medium" }
      : { sentence: Number(m[1]), chunk: 0, confidence: "high" };
  });
  return { attributions };
}

/**
 * RPI_TEST_MODE Claude transport, so end-to-end tests run offline and without an API key.
 * Generation quotes the first injected chunk (or gives the canned ungrounded answer); attribution
 * tool calls are answered by word overlap.
 */
export function createTestModeClaudeFetch(): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).endsWith("/count_tokens")) {
      const { system, messages } = JSON.parse(String(init?.body)) as {
        system: string;
        messages: { content: string }[];
      };
      const text = system + messages.map((m) => m.content).join("");
      return Response.json({ input_tokens: Math.ceil(text.length / 4) });
    }
    const body = JSON.parse(String(init?.body)) as {
      system: string;
      messages: { content: string }[];
      model: string;
      tools?: { name: string }[];
    };
    const user = body.messages[0]?.content ?? "";
    if (body.tools?.length) {
      return claudeToolResponse(body.tools[0]!.name, attributeOffline(user), { model: body.model });
    }

    const prompt = `${body.system}\n${user}`;
    const match = SOURCE_BLOCK.exec(prompt);
    const sentence = match?.[2]?.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? match?.[2];
    const answer = user.trimEnd().endsWith(UNGROUNDED_QUERY)
      ? UNGROUNDED_ANSWER
      : match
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
