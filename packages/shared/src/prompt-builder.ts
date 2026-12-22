import { estimateTokens } from "./tokens";
import type { PromptPayload, PromptSection, ScoreMetric } from "./types";

export const DEFAULT_SYSTEM_PROMPT_TEMPLATE = `You are a helpful assistant. Answer the user's question using only the context below.
If the context does not contain the answer, say so.

<context>
{{chunks}}
</context>`;

export interface PromptChunk {
  id: string;
  text: string;
  source: string;
  score: number;
  /** A rank-fusion score is labelled "fused" in the optional score suffix: it is not a similarity. */
  rawMetric?: ScoreMetric;
}

export interface BuildPromptInput {
  /** System prompt template; supports {{chunks}} and {{query}}. */
  template: string;
  /** Chunks to inject, already filtered and ordered. */
  chunks: PromptChunk[];
  query: string;
  includeScoresInPrompt?: boolean;
}

export interface BuiltPrompt extends PromptPayload {
  warnings: string[];
}

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

/** Canonical rendering of what is sent: the system prompt and the single user message. */
export function renderFullPrompt(systemPrompt: string, userMessage: string): string {
  return `[SYSTEM]\n${systemPrompt}\n\n[USER]\n${userMessage}`;
}

type Part =
  | { kind: "system" | "query" | "text"; text: string }
  | { kind: "chunks"; text: string; chunkSpans: { id: string; start: number; end: number }[] };

function formatChunks(chunks: PromptChunk[], includeScores: boolean) {
  const chunkSpans: { id: string; start: number; end: number }[] = [];
  let text = "";
  chunks.forEach((chunk, i) => {
    if (i > 0) text += "\n\n";
    const label = chunk.rawMetric === "rank_fusion" ? "fused" : "score";
    const suffix = includeScores ? ` (chunk ${i + 1}, ${label} ${chunk.score.toFixed(2)})` : "";
    const start = text.length;
    text += `[Source: ${chunk.source}]${suffix}\n${chunk.text}`;
    chunkSpans.push({ id: chunk.id, start, end: text.length });
  });
  return { kind: "chunks" as const, text, chunkSpans };
}

/** Splits the template into literal and placeholder parts. Never evaluates template content. */
function parseTemplate(template: string, chunksPart: Part, query: string, warnings: string[]) {
  const parts: Part[] = [];
  let hasChunks = false;
  let last = 0;
  const literal = (text: string) => {
    if (text) parts.push({ kind: "system", text });
  };
  for (const match of template.matchAll(PLACEHOLDER)) {
    literal(template.slice(last, match.index));
    last = match.index + match[0].length;
    const name = match[1];
    if (name === "chunks") {
      hasChunks = true;
      parts.push(chunksPart);
    } else if (name === "query") {
      parts.push({ kind: "query", text: query });
    } else {
      literal(match[0]);
      warnings.push(`Unknown placeholder ${match[0]} was left as-is.`);
    }
  }
  literal(template.slice(last));
  return { parts, hasChunks };
}

/**
 * Builds the exact prompt sent to Claude. Pure and deterministic so the UI can rebuild
 * previews (threshold slider, template editor) identically to the server.
 */
export function buildPrompt({
  template,
  chunks,
  query,
  includeScoresInPrompt = false,
}: BuildPromptInput): BuiltPrompt {
  const warnings: string[] = [];
  const chunksPart = formatChunks(chunks, includeScoresInPrompt);
  const { parts: systemParts, hasChunks } = parseTemplate(template, chunksPart, query, warnings);

  const userParts: Part[] = [];
  if (!hasChunks && chunks.length > 0) {
    userParts.push(chunksPart, { kind: "text", text: "\n\n" });
    warnings.push("Template has no {{chunks}} placeholder: chunks were added to the user message.");
  }
  userParts.push({ kind: "query", text: query });
  if (chunks.length === 0)
    warnings.push("No chunks passed the threshold: the prompt contains no retrieved context.");

  const sections: PromptSection[] = [];
  let fullPrompt = "";
  const append = (text: string) => (fullPrompt += text);
  const emit = (parts: Part[]) => {
    for (const part of parts) {
      const start = fullPrompt.length;
      append(part.text);
      if (part.kind === "text" || part.text.length === 0) continue;
      sections.push({
        kind: part.kind,
        start,
        end: fullPrompt.length,
        tokenEstimate: estimateTokens(part.text),
      });
      if (part.kind === "chunks") {
        for (const span of part.chunkSpans) {
          sections.push({
            kind: "chunk",
            chunkId: span.id,
            start: start + span.start,
            end: start + span.end,
            tokenEstimate: estimateTokens(part.text.slice(span.start, span.end)),
          });
        }
      }
    }
  };

  append("[SYSTEM]\n");
  emit(systemParts);
  append("\n\n[USER]\n");
  emit(userParts);

  const systemPrompt = systemParts.map((p) => p.text).join("");
  const userMessage = userParts.map((p) => p.text).join("");
  const systemTemplateText = systemParts
    .filter((p) => p.kind === "system")
    .map((p) => p.text)
    .join("");
  const tokenBreakdown = {
    system: estimateTokens(systemTemplateText),
    chunks: estimateTokens(chunksPart.text),
    query: estimateTokens(query),
  };

  return {
    systemPrompt,
    chunksBlock: chunksPart.text,
    userQuery: query,
    userMessage,
    fullPrompt,
    sections,
    tokenEstimate: tokenBreakdown.system + tokenBreakdown.chunks + tokenBreakdown.query,
    tokenBreakdown,
    includedChunkIds: chunks.map((c) => c.id),
    warnings,
  };
}
