import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { findPromptConflicts, generationKindOf, generationProviderOf } from "@rpi/shared";
import type { InspectionPayload, PromptPayload, PromptSection } from "@rpi/shared";
import { TermHelp } from "./Glossary";
import { TokenBreakdown } from "./TokenBreakdown";
import type { ExactCount } from "./TokenBreakdown";

/** Renders [SYSTEM]/[USER] markers inside unlabelled text as visible boundaries. */
function Gap({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[SYSTEM\]|\[USER\])/).map((part, i) =>
        part === "[SYSTEM]" || part === "[USER]" ? (
          <span
            key={i}
            className="boundary"
            data-boundary={part === "[SYSTEM]" ? "system" : "user"}
          >
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Splits [start, end) of `text` into the given non-overlapping spans and the gaps between them. */
function spansWithGaps(
  text: string,
  start: number,
  end: number,
  spans: PromptSection[],
  render: (s: PromptSection) => ReactNode,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let pos = start;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start > pos) nodes.push(<Gap key={`gap-${pos}`} text={text.slice(pos, span.start)} />);
    nodes.push(render(span));
    pos = span.end;
  }
  if (pos < end) nodes.push(<Gap key={`gap-${pos}`} text={text.slice(pos, end)} />);
  return nodes;
}

/** System text with instructions that contradict using the context marked. */
function SystemText({ text }: { text: string }) {
  const conflicts = findPromptConflicts(text);
  if (conflicts.length === 0) return <>{text}</>;
  const nodes: ReactNode[] = [];
  let pos = 0;
  for (const { start, end } of conflicts) {
    if (start < pos) continue;
    nodes.push(text.slice(pos, start));
    nodes.push(
      <mark key={start} className="conflict" title="Contradicts using the retrieved context">
        {text.slice(start, end)}
      </mark>,
    );
    pos = end;
  }
  nodes.push(text.slice(pos));
  return <>{nodes}</>;
}

function SectionedPrompt({
  fullPrompt,
  sections,
}: {
  fullPrompt: string;
  sections: PromptSection[];
}) {
  const topLevel = sections.filter((s) => s.kind !== "chunk");
  const chunkSections = sections.filter((s) => s.kind === "chunk");
  return (
    <pre className="prompt" data-testid="full-prompt">
      {spansWithGaps(fullPrompt, 0, fullPrompt.length, topLevel, (section) => (
        <span
          key={`${section.kind}-${section.start}`}
          className={`section section-${section.kind}`}
          data-section={section.kind}
        >
          {section.kind === "chunks" ? (
            spansWithGaps(
              fullPrompt,
              section.start,
              section.end,
              chunkSections.filter((c) => c.start >= section.start && c.end <= section.end),
              (chunk) => (
                <span
                  key={`chunk-${chunk.start}`}
                  className="section section-chunk"
                  data-section="chunk"
                  data-chunk-id={chunk.chunkId}
                >
                  {fullPrompt.slice(chunk.start, chunk.end)}
                </span>
              ),
            )
          ) : section.kind === "system" ? (
            <SystemText text={fullPrompt.slice(section.start, section.end)} />
          ) : (
            fullPrompt.slice(section.start, section.end)
          )}
        </span>
      ))}
    </pre>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
      }}
    >
      {copied ? "Copied" : "Copy prompt"}
    </button>
  );
}

export function PromptPanel({
  payload,
  prompt = payload?.prompt,
  driftBanner,
  controls,
  exactCount,
}: {
  payload?: InspectionPayload | undefined;
  /** The prompt to show: the executed one, or a client-side preview. */
  prompt?: PromptPayload | undefined;
  /** Rendered above the prompt while the preview has drifted from the executed run. */
  driftBanner?: ReactNode;
  /** Template editor and ordering controls, shown above the prompt. */
  controls?: ReactNode;
  /** "Count exactly" state for the prompt shown. */
  exactCount?: ExactCount | undefined;
}) {
  // Fidelity stops at the JSON for a server that applies its own chat template (§19.2.1).
  const chatTemplate =
    payload !== undefined && generationKindOf(generationProviderOf(payload)) !== "claude";
  return (
    <section className="panel" aria-labelledby="prompt-title">
      <h2 id="prompt-title">Injected prompt</h2>
      {controls}
      {!payload || !prompt ? (
        <p className="empty">The exact prompt sent to Claude appears here.</p>
      ) : (
        <>
          {driftBanner}
          {payload.metadata.pipeline && (
            <p className="field-help">Built by the inspector from the packed chunks</p>
          )}
          {chatTemplate && (
            <p
              className="field-help"
              data-note="chat-template"
              role="note"
              aria-label="Chat-template boundary"
              aria-describedby="chat-template-help"
            >
              This is the JSON sent to the server. The server applies its own chat template before
              tokenising; the inspector does not see the final token string.
              <TermHelp id="chat-template-help" term="Chat-template boundary" />
            </p>
          )}
          <div className="panel-toolbar">
            <TokenBreakdown
              estimate={prompt.tokenEstimate}
              breakdown={prompt.tokenBreakdown}
              chunks={prompt.sections.flatMap((section) =>
                section.kind === "chunk" && section.chunkId
                  ? [{ chunkId: section.chunkId, tokenEstimate: section.tokenEstimate }]
                  : [],
              )}
              model={payload.request.model}
              actualInputTokens={
                prompt === payload.prompt && payload.response.inputTokens > 0
                  ? payload.response.inputTokens
                  : undefined
              }
              exact={chatTemplate ? undefined : exactCount}
              figure={
                prompt === payload.prompt ? payload.metadata.generation?.promptTokens : undefined
              }
              window={payload.metadata.generation?.contextWindow}
            />
            <CopyButton text={prompt.fullPrompt} />
          </div>
          <ul className="legend" aria-label="Prompt sections">
            <li className="section-system">System</li>
            <li className="section-chunks">Retrieved chunks</li>
            <li className="section-query">User query</li>
          </ul>
          <SectionedPrompt fullPrompt={prompt.fullPrompt} sections={prompt.sections} />
        </>
      )}
    </section>
  );
}
