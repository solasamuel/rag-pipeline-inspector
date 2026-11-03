import { useId, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Attribution } from "@rpi/shared";
import { colourFor, confidenceLabel, opacityFor } from "../attribution-palette";

export interface AttributedTextProps {
  text: string;
  attribution: readonly Attribution[];
  /** Source of each chunk id. */
  sourceOf: (chunkId: string) => string;
  /** Called with the chunk id of the hovered or focused sentence, or undefined. */
  onActiveChunk?: (chunkId: string | undefined) => void;
}

export function describeAttribution(a: Attribution, sourceOf: (chunkId: string) => string) {
  if (a.chunkId === null) return "Not found in the retrieved chunks (model knowledge)";
  const method = a.method === "substring" ? "direct quote" : "inferred by Claude";
  return `${sourceOf(a.chunkId)} · ${method} · ${confidenceLabel(a.confidence)} confidence`;
}

/** The response with each sentence coloured by its source chunk (ARCHITECTURE §11.4). */
export function AttributedText({
  text,
  attribution,
  sourceOf,
  onActiveChunk,
}: AttributedTextProps) {
  const baseId = useId();
  const [active, setActive] = useState<number>();
  const activate = (index: number | undefined) => {
    setActive(index);
    onActiveChunk?.(index === undefined ? undefined : (attribution[index]?.chunkId ?? undefined));
  };

  const nodes: ReactNode[] = [];
  let pos = 0;
  attribution.forEach((a, i) => {
    if (a.start > pos) nodes.push(text.slice(pos, a.start));
    const attributed = a.chunkIndex !== null;
    nodes.push(
      <span
        key={a.sentenceIndex}
        tabIndex={0}
        data-sentence-index={a.sentenceIndex}
        data-method={a.method}
        {...(attributed
          ? { "data-chunk-index": a.chunkIndex, "data-opacity": opacityFor(a.confidence) }
          : {})}
        className={
          attributed ? `sentence attributed method-${a.method}` : "sentence model-knowledge"
        }
        style={
          attributed
            ? ({
                "--attribution-colour": colourFor(a.chunkIndex!),
                "--attribution-alpha": `${Math.round(opacityFor(a.confidence) * 100)}%`,
              } as CSSProperties)
            : undefined
        }
        aria-describedby={`${baseId}-d${i}`}
        onMouseEnter={() => activate(i)}
        onMouseLeave={() => activate(undefined)}
        onFocus={() => activate(i)}
        onBlur={() => activate(undefined)}
      >
        {text.slice(a.start, a.end)}
        {attributed && <sup className="chunk-badge">[{a.chunkIndex! + 1}]</sup>}
      </span>,
    );
    pos = a.end;
  });
  if (pos < text.length) nodes.push(text.slice(pos));

  return (
    <>
      <p className="response-text attributed-text" data-testid="response-text">
        {nodes}
      </p>
      <div hidden>
        {attribution.map((a, i) => (
          <span key={a.sentenceIndex} id={`${baseId}-d${i}`}>
            {describeAttribution(a, sourceOf)}
          </span>
        ))}
      </div>
      {active !== undefined && attribution[active] && (
        <div role="tooltip" className="attribution-tooltip">
          {describeAttribution(attribution[active], sourceOf)}
        </div>
      )}
    </>
  );
}
