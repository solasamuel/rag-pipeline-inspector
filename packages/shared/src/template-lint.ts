export interface TemplateIssue {
  kind: "unknown-placeholder" | "missing-chunks" | "conflict";
  message: string;
  /** Offsets into the template, where the issue is a span of it. */
  start?: number;
  end?: number;
}

export interface PromptConflict {
  start: number;
  end: number;
  text: string;
}

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;
const KNOWN = ["chunks", "query"];

/** Instructions that tell the model not to rely on the retrieved context. */
const CONFLICTS = [
  /\b(?:do not|don't|never)\s+(?:use|rely on|refer to|look at|consult)\s+(?:the\s+|any\s+)?(?:provided\s+)?(?:context|documents|sources|information below)\b/gi,
  /\bignore\s+(?:the\s+|any\s+|all\s+)?(?:provided\s+|retrieved\s+)?(?:context|documents|sources|information)\b/gi,
  /\banswer\s+(?:only\s+)?(?:from|using|with)\s+(?:your\s+own|general|prior)\s+knowledge\b/gi,
];

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** Spans of `text` that contradict "answer from the context", in order. */
export function findPromptConflicts(text: string): PromptConflict[] {
  const found: PromptConflict[] = [];
  for (const pattern of CONFLICTS) {
    for (const match of text.matchAll(pattern)) {
      found.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Problems worth flagging while editing a system prompt template (ARCHITECTURE §8.2). */
export function lintTemplate(template: string): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  let hasChunks = false;
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (name === "chunks") hasChunks = true;
    if (KNOWN.includes(name)) continue;
    const suggestion = KNOWN.find((known) => editDistance(name.toLowerCase(), known) <= 2);
    issues.push({
      kind: "unknown-placeholder",
      message: `Unknown placeholder ${match[0]}${suggestion ? ` — did you mean {{${suggestion}}}?` : ""}`,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  if (!hasChunks) {
    issues.push({
      kind: "missing-chunks",
      message: "No {{chunks}} placeholder: retrieved chunks are added to the user message instead.",
    });
  }
  for (const conflict of findPromptConflicts(template)) {
    issues.push({
      kind: "conflict",
      message: `Contradicts using the retrieved context: “${conflict.text}”`,
      start: conflict.start,
      end: conflict.end,
    });
  }
  return issues;
}
