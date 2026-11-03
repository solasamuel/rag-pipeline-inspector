import { segmentSentences } from "@rpi/shared";

export interface ChunkingOptions {
  minChars?: number;
  maxChars?: number;
}

export interface TextChunk {
  /** CRLF normalised to LF. */
  text: string;
  /** Offsets into the original text. */
  charStart: number;
  charEnd: number;
}

type Span = [start: number, end: number];

const BLANK_LINE = /\r?\n[ \t\r]*\n/g;

function trimSpan(text: string, [start, end]: Span): Span | undefined {
  while (start < end && /\s/.test(text[start]!)) start++;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return start < end ? [start, end] : undefined;
}

function paragraphs(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const match of text.matchAll(BLANK_LINE)) {
    spans.push([last, match.index]);
    last = match.index + match[0].length;
  }
  spans.push([last, text.length]);
  return spans.map((s) => trimSpan(text, s)).filter((s): s is Span => s !== undefined);
}

/**
 * Splits text with no usable sentence boundary on whitespace into roughly equal pieces of at
 * most maxChars, so no tiny remainder is left; text without whitespace is cut at maxChars.
 */
function hardSplit(text: string, [start, end]: Span, maxChars: number): Span[] {
  const pieces: Span[] = [];
  const target = Math.ceil((end - start) / Math.ceil((end - start) / (maxChars * 0.9)));
  while (end - start > maxChars) {
    const limit = start + maxChars;
    let cut = -1;
    for (let i = Math.min(start + target, limit); i > start; i--) {
      if (/\s/.test(text[i]!)) {
        cut = i;
        break;
      }
    }
    if (cut === -1) {
      for (let i = limit; i > start + target; i--) {
        if (/\s/.test(text[i]!)) {
          cut = i;
          break;
        }
      }
    }
    if (cut === -1) cut = limit;
    const piece = trimSpan(text, [start, cut]);
    if (piece) pieces.push(piece);
    start = trimSpan(text, [cut, end])?.[0] ?? end;
  }
  const rest = trimSpan(text, [start, end]);
  if (rest) pieces.push(rest);
  return pieces;
}

/** Packs whole sentences into pieces of at most maxChars; oversize sentences are hard-split. */
function splitLong(text: string, [start, end]: Span, maxChars: number): Span[] {
  const pieces: Span[] = [];
  let current: Span | undefined;
  for (const sentence of segmentSentences(text.slice(start, end))) {
    const span: Span = [start + sentence.start, start + sentence.end];
    if (current && span[1] - current[0] <= maxChars) {
      current[1] = span[1];
      continue;
    }
    if (current) pieces.push(current);
    current = undefined;
    if (span[1] - span[0] > maxChars) pieces.push(...hardSplit(text, span, maxChars));
    else current = [...span];
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Paragraph chunking (ARCHITECTURE §7.5): split on blank lines, split paragraphs longer than
 * maxChars on sentence boundaries, merge pieces shorter than minChars into the next, and fold a
 * short trailing piece into the previous one while the result stays within 1.2 × maxChars.
 */
export function chunkText(
  text: string,
  { minChars = 100, maxChars = 500 }: ChunkingOptions = {},
): TextChunk[] {
  const ceiling = maxChars * 1.2;
  const pieces = paragraphs(text).flatMap((p) =>
    p[1] - p[0] > maxChars ? splitLong(text, p, maxChars) : [p],
  );

  const merged: Span[] = [];
  let current: Span | undefined;
  for (const piece of pieces) {
    if (current && current[1] - current[0] < minChars && piece[1] - current[0] <= ceiling) {
      current[1] = piece[1];
      continue;
    }
    if (current) merged.push(current);
    current = [...piece];
  }
  if (current) {
    const previous = merged.at(-1);
    if (previous && current[1] - current[0] < minChars && current[1] - previous[0] <= ceiling) {
      previous[1] = current[1];
    } else {
      merged.push(current);
    }
  }

  return merged.map(([charStart, charEnd]) => ({
    text: text.slice(charStart, charEnd).replace(/\r\n/g, "\n"),
    charStart,
    charEnd,
  }));
}
