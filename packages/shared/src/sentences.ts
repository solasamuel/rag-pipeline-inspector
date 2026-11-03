export interface Sentence {
  text: string;
  /** Offsets into the segmented text: text.slice(start, end) === sentence. */
  start: number;
  end: number;
}

export interface SegmentOptions {
  /** false forces the regex fallback used where Intl.Segmenter is unavailable. */
  segmenter?: boolean;
}

const FENCE = /```[\s\S]*?(?:```|$)/g;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/;
/** Abbreviations that rarely end a sentence; a segment ending in one continues into the next. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|mr|mrs|ms|dr|prof|st|vs|cf|no|approx)\.$/i;

type Span = [start: number, end: number];

/** Trims a span to its non-whitespace content; undefined when nothing is left. */
function trimSpan(text: string, [start, end]: Span): Span | undefined {
  while (start < end && /\s/.test(text[start]!)) start++;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return start < end ? [start, end] : undefined;
}

let segmenter: Intl.Segmenter | undefined;
function intlBoundaries(text: string, [start, end]: Span): Span[] {
  segmenter ??= new Intl.Segmenter("en", { granularity: "sentence" });
  return [...segmenter.segment(text.slice(start, end))].map((s): Span => [
    start + s.index,
    start + s.index + s.segment.length,
  ]);
}

/** Splits after terminal punctuation followed by whitespace, and at line breaks. */
function regexBoundaries(text: string, [start, end]: Span): Span[] {
  const spans: Span[] = [];
  const boundary = /[.!?]+["')\]]*(?=\s)|\n/g;
  const region = text.slice(start, end);
  let last = 0;
  for (const match of region.matchAll(boundary)) {
    const cut = match.index + match[0].length;
    spans.push([start + last, start + cut]);
    last = cut;
  }
  spans.push([start + last, end]);
  return spans;
}

function segmentProse(text: string, region: Span, useIntl: boolean): Span[] {
  const raw = (useIntl ? intlBoundaries : regexBoundaries)(text, region)
    .map((span) => trimSpan(text, span))
    .filter((span): span is Span => span !== undefined);
  const merged: Span[] = [];
  for (const span of raw) {
    const previous = merged.at(-1);
    if (previous && ABBREVIATION.test(text.slice(previous[0], previous[1]))) previous[1] = span[1];
    else merged.push([...span]);
  }
  return merged;
}

/** Splits a region outside code fences into list-item units and prose runs. */
function segmentRegion(text: string, [start, end]: Span, useIntl: boolean, out: Span[]) {
  let prose: Span | undefined;
  const flush = () => {
    if (prose) out.push(...segmentProse(text, prose, useIntl));
    prose = undefined;
  };
  let lineStart = start;
  while (lineStart < end) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 || newline >= end ? end : newline + 1;
    const atLineStart = lineStart === 0 || text[lineStart - 1] === "\n";
    if (atLineStart && LIST_ITEM.test(text.slice(lineStart, lineEnd))) {
      flush();
      const item = trimSpan(text, [lineStart, lineEnd]);
      if (item) out.push(item);
    } else if (prose) {
      prose[1] = lineEnd;
    } else {
      prose = [lineStart, lineEnd];
    }
    lineStart = lineEnd;
  }
  flush();
}

/**
 * Sentence boundaries with exact offsets (ARCHITECTURE §11.1). Markdown list items and fenced code
 * blocks are single units; common abbreviations such as "e.g." do not end a sentence.
 */
export function segmentSentences(text: string, options: SegmentOptions = {}): Sentence[] {
  const useIntl = options.segmenter !== false && typeof Intl.Segmenter === "function";
  const spans: Span[] = [];
  let last = 0;
  for (const fence of text.matchAll(FENCE)) {
    segmentRegion(text, [last, fence.index], useIntl, spans);
    spans.push([fence.index, fence.index + fence[0].length]);
    last = fence.index + fence[0].length;
  }
  segmentRegion(text, [last, text.length], useIntl, spans);
  return spans.map(([start, end]) => ({ text: text.slice(start, end), start, end }));
}
