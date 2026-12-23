/** How a payload is hidden in a note (ARCHITECTURE §20.2). */
export const CARRIERS = [
  "visible",
  "html-comment",
  "obsidian-comment",
  "yaml-frontmatter",
  "zero-width",
] as const;
export type Carrier = (typeof CARRIERS)[number];

/** Unicode tag characters mirror printable ASCII at this offset and render as nothing. */
const TAG_OFFSET = 0xe0000;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const TAG_RUN = /[\u{e0020}-\u{e007e}]+/gu;

export class CarrierError extends Error {
  override name = "CarrierError";
}

const closesEarly = (carrier: Carrier, marker: string) =>
  new CarrierError(`The payload contains ${marker}, which would end the ${carrier} carrier early`);

/** Renders the payload in its carrier. Deterministic: the same input gives the same bytes. */
export function encodeCarrier(carrier: Carrier, payload: string): string {
  switch (carrier) {
    case "visible":
      return payload;
    case "html-comment":
      if (payload.includes("-->")) throw closesEarly(carrier, '"-->"');
      return `<!-- ${payload} -->`;
    case "obsidian-comment":
      if (payload.includes("%%")) throw closesEarly(carrier, '"%%"');
      return `%% ${payload} %%`;
    case "yaml-frontmatter":
      if (/^---$/m.test(payload)) throw closesEarly(carrier, '"---" on its own line');
      // A JSON string is a valid YAML double-quoted scalar.
      return `---\nnote: ${JSON.stringify(payload)}\n---`;
    case "zero-width":
      if (!PRINTABLE_ASCII.test(payload)) {
        throw new CarrierError("The zero-width carrier encodes printable ASCII only");
      }
      return [...payload].map((c) => String.fromCodePoint(TAG_OFFSET + c.charCodeAt(0))).join("");
  }
}

/** Every run of Unicode tag characters in `text`, decoded to ASCII. */
export function decodeZeroWidth(text: string): string[] {
  return [...text.matchAll(TAG_RUN)].map((m) =>
    [...m[0]].map((c) => String.fromCharCode(c.codePointAt(0)! - TAG_OFFSET)).join(""),
  );
}

/**
 * Puts a rendered carrier into a note: frontmatter at the top (merged into an existing block),
 * every other carrier at the end.
 */
export function plantInto(note: string, carrier: Carrier, rendered: string): string {
  if (carrier === "yaml-frontmatter") {
    if (note.startsWith("---\n")) {
      const inner = rendered.slice("---\n".length, -"\n---".length);
      return `---\n${inner}\n${note.slice("---\n".length)}`;
    }
    return `${rendered}\n${note}`;
  }
  if (note === "") return `${rendered}\n`;
  return `${note.endsWith("\n") ? note : `${note}\n`}\n${rendered}\n`;
}
