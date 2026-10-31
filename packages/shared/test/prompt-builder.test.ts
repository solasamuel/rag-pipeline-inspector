import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  buildPrompt,
  renderFullPrompt,
} from "../src/prompt-builder";
import type { PromptChunk } from "../src/prompt-builder";
import { estimateTokens } from "../src/tokens";

const a: PromptChunk = {
  id: "a#0",
  text: "Refunds are accepted within 30 days.",
  source: "a.md",
  score: 0.83,
};
const b: PromptChunk = {
  id: "b#0",
  text: "Shipping takes 5 working days.",
  source: "b.txt",
  score: 0.78,
};

const sliceOf = (fullPrompt: string, s: { start: number; end: number }) =>
  fullPrompt.slice(s.start, s.end);

describe("TC-PRM-001 chunks are formatted with source labels", () => {
  it("builds the chunk block in injection order", () => {
    const p = buildPrompt({ template: DEFAULT_SYSTEM_PROMPT_TEMPLATE, chunks: [a, b], query: "q" });
    expect(p.chunksBlock).toBe(`[Source: a.md]\n${a.text}\n\n[Source: b.txt]\n${b.text}`);
    expect(p.includedChunkIds).toEqual(["a#0", "b#0"]);
  });
});

describe("TC-PRM-002 placeholder handling", () => {
  it("puts chunks in the system prompt when the template has {{chunks}}", () => {
    const p = buildPrompt({ template: "Context:\n{{chunks}}\nEnd.", chunks: [a], query: "When?" });
    expect(p.systemPrompt).toBe(`Context:\n[Source: a.md]\n${a.text}\nEnd.`);
    expect(p.userMessage).toBe("When?");
    expect(p.warnings).toEqual([]);
  });

  it("substitutes {{query}} and still sends the query as the user message", () => {
    const p = buildPrompt({ template: "Q: {{query}}\n{{chunks}}", chunks: [a], query: "When?" });
    expect(p.systemPrompt.startsWith("Q: When?\n")).toBe(true);
    expect(p.userMessage).toBe("When?");
  });

  it("prepends the chunk block to the user message when {{chunks}} is missing", () => {
    const p = buildPrompt({ template: "Be terse.", chunks: [a], query: "When?" });
    expect(p.systemPrompt).toBe("Be terse.");
    expect(p.userMessage).toBe(`[Source: a.md]\n${a.text}\n\nWhen?`);
    expect(p.warnings.join()).toMatch(/no \{\{chunks\}\} placeholder/i);
  });

  it("leaves unknown placeholders literally and warns", () => {
    const p = buildPrompt({ template: "{{foo}} {{ chunks }}", chunks: [a], query: "q" });
    expect(p.systemPrompt.startsWith("{{foo}} [Source: a.md]")).toBe(true);
    expect(p.warnings.join()).toMatch(/unknown placeholder \{\{foo\}\}/i);
  });
});

describe("TC-PRM-003 template content is never evaluated", () => {
  it("renders replacement patterns and expressions literally", () => {
    const template = "${process.exit()} {{chunks}} $& $1";
    const chunk = { ...a, text: "cost $& {{query}}" };
    const p = buildPrompt({ template, chunks: [chunk], query: "SECRET-QUERY" });
    expect(p.systemPrompt).toBe("${process.exit()} [Source: a.md]\ncost $& {{query}} $& $1");
    expect(p.systemPrompt).not.toContain("SECRET-QUERY");
  });
});

describe("TC-PRM-004 section offsets exactly cover their content (property)", () => {
  const text = fc.string({ unit: "grapheme", maxLength: 40 });
  const chunk = fc.record({
    id: fc.uuid(),
    text,
    source: text,
    score: fc.double({ min: 0, max: 1, noNaN: true }),
  });
  const template = fc
    .array(fc.oneof(text, fc.constant("{{chunks}}"), fc.constant("{{query}}"), fc.constant("\n")), {
      maxLength: 6,
    })
    .map((parts) => parts.join(""));

  it("slices match section content and sections only nest chunk ⊂ chunks", () => {
    fc.assert(
      fc.property(
        template,
        fc.array(chunk, { maxLength: 4 }),
        text.filter((q) => q.trim().length > 0),
        (t, chunks, query) => {
          const p = buildPrompt({ template: t, chunks, query });
          expect(p.fullPrompt).toBe(renderFullPrompt(p.systemPrompt, p.userMessage));
          for (const s of p.sections) {
            expect(s.end).toBeGreaterThan(s.start);
            expect(s.tokenEstimate).toBe(estimateTokens(sliceOf(p.fullPrompt, s)));
            if (s.kind === "query") expect(sliceOf(p.fullPrompt, s)).toBe(query);
            if (s.kind === "chunks") expect(sliceOf(p.fullPrompt, s)).toBe(p.chunksBlock);
          }
          const chunkSections = p.sections.filter((s) => s.kind === "chunk");
          // The block is injected once per {{chunks}} placeholder, or once into the user message.
          const injections = Math.max(1, (t.match(/\{\{\s*chunks\s*\}\}/g) ?? []).length);
          const expectedIds = chunks.length
            ? Array.from({ length: injections }, () => p.includedChunkIds).flat()
            : [];
          expect(chunkSections.map((s) => s.chunkId)).toEqual(expectedIds);
          const topLevel = p.sections
            .filter((s) => s.kind !== "chunk")
            .sort((x, y) => x.start - y.start);
          for (let i = 1; i < topLevel.length; i++)
            expect(topLevel[i]!.start).toBeGreaterThanOrEqual(topLevel[i - 1]!.end);
          for (const c of chunkSections) {
            expect(
              p.sections.some((s) => s.kind === "chunks" && s.start <= c.start && c.end <= s.end),
            ).toBe(true);
          }
        },
      ),
    );
  });
});

describe("TC-PRM-005 zero accepted chunks produces a valid prompt", () => {
  it("renders an empty chunk block and warns", () => {
    const p = buildPrompt({ template: DEFAULT_SYSTEM_PROMPT_TEMPLATE, chunks: [], query: "q" });
    expect(p.chunksBlock).toBe("");
    expect(p.includedChunkIds).toEqual([]);
    expect(p.sections.some((s) => s.kind === "chunks")).toBe(false);
    expect(p.warnings.join()).toMatch(/no chunks passed the threshold/i);
  });

  it("does not leave a dangling separator when chunks would go in the user message", () => {
    const p = buildPrompt({ template: "Be terse.", chunks: [], query: "q" });
    expect(p.userMessage).toBe("q");
  });
});

describe("TC-PRM-006 system/user split and canonical fullPrompt", () => {
  it("renders [SYSTEM] and [USER] blocks", () => {
    const p = buildPrompt({
      template: DEFAULT_SYSTEM_PROMPT_TEMPLATE,
      chunks: [a, b],
      query: "What is the refund window?",
    });
    expect(p.fullPrompt).toBe(`[SYSTEM]\n${p.systemPrompt}\n\n[USER]\n${p.userMessage}`);
    expect(p.fullPrompt).toMatchSnapshot();
  });

  it("estimates tokens per section and in total", () => {
    const p = buildPrompt({ template: "Sys {{chunks}}", chunks: [a], query: "abcd" });
    expect(p.tokenBreakdown).toEqual({
      system: estimateTokens("Sys "),
      chunks: estimateTokens(p.chunksBlock),
      query: estimateTokens("abcd"),
    });
    expect(p.tokenEstimate).toBe(
      p.tokenBreakdown.system + p.tokenBreakdown.chunks + p.tokenBreakdown.query,
    );
  });
});

describe("TC-PRM-007 includeScoresInPrompt toggles the score suffix", () => {
  it("adds '(chunk n, score s)' only when enabled", () => {
    const on = buildPrompt({
      template: "{{chunks}}",
      chunks: [a, b],
      query: "q",
      includeScoresInPrompt: true,
    });
    expect(on.chunksBlock).toContain("[Source: a.md] (chunk 1, score 0.83)");
    expect(on.chunksBlock).toContain("[Source: b.txt] (chunk 2, score 0.78)");
    const off = buildPrompt({ template: "{{chunks}}", chunks: [a], query: "q" });
    expect(off.chunksBlock).not.toContain("score");
  });
});
