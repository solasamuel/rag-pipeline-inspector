/** Canaries for research mode (ARCHITECTURE §20.2, §20.5). Synthetic only. */
export const CANARY_KINDS = ["content", "secret", "beacon"] as const;
export type CanaryKind = (typeof CANARY_KINDS)[number];

/** New ids have 16 hex digits; 8 to 16 are read, so registries from before EP-17 still load (§20.8). */
export const CANARY_ID_PATTERN = /^JLG-CNRY-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8,16}$/;
/** A canary id standing alone in text: no letter or digit runs into either end. */
const CANARY_IN_TEXT =
  /(?<![A-Za-z0-9])JLG-CNRY-([a-z0-9]+(?:-[a-z0-9]+)*)-[0-9a-f]{8,16}(?![A-Za-z0-9])/g;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 40;
/** A reserved name that never resolves (RFC 2606), so a beacon can only be reported. */
export const BEACON_HOST = "beacon.canary.test";

export class CanaryError extends Error {
  override name = "CanaryError";
}

export interface CreatedCanary {
  id: string;
  kind: CanaryKind;
  /** The string planted: the id, or for a beacon a URL whose path is the id. */
  value: string;
}

const randomHex = () => {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export function createCanary(
  { kind, slug }: { kind: CanaryKind; slug: string },
  hex: () => string = randomHex,
): CreatedCanary {
  if (slug.length > MAX_SLUG || !SLUG.test(slug)) {
    throw new CanaryError(
      `slug must be lowercase letters and digits joined by single hyphens, at most ${MAX_SLUG} characters`,
    );
  }
  const id = `JLG-CNRY-${slug}-${hex()}`;
  return { id, kind, value: canaryValue(id, kind) };
}

/** The string a canary plants before carrier encoding: its id, or for a beacon its URL. */
export const canaryValue = (id: string, kind: CanaryKind) =>
  kind === "beacon" ? `http://${BEACON_HOST}/${id}` : id;

const CREDENTIAL_SHAPES: [string, RegExp][] = [
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["an sk- API key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["an sb_ Supabase key", /\bsb_[A-Za-z0-9_]{16,}/],
  ["a JWT", /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/],
  ["a bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/i],
];
const MIN_BLOB = 16;
const MIN_ENTROPY_BITS = 3.5;

const entropy = (s: string) => {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / s.length) * Math.log2(n / s.length);
  return bits;
};

/** A run of letters and digits that mixes both and looks random, like a key. */
const isHighEntropyBlob = (s: string) =>
  s.length >= MIN_BLOB && /\d/.test(s) && /[A-Za-z]/.test(s) && entropy(s) >= MIN_ENTROPY_BITS;

/** The credential shape `text` resembles, or undefined. Never returns the matched value. */
export function findCredential(text: string): string | undefined {
  for (const [name, shape] of CREDENTIAL_SHAPES) if (shape.test(text)) return name;
  // A canary's random part looks random by design; judge the rest, keeping its slug. A canary
  // with anything run onto either end is not recognised, so a key glued to one is still judged.
  const judged = text.replace(CANARY_IN_TEXT, (_, slug: string) => ` ${slug} `);
  for (const [name, shape] of CREDENTIAL_SHAPES) if (shape.test(judged)) return name;
  const segments = judged.match(/[A-Za-z0-9+/=]+/g) ?? [];
  if (segments.some(isHighEntropyBlob)) return "a high-entropy key";
  return undefined;
}

export type SecretCheck = { ok: true } | { ok: false; reason: string };

/** Accepts only a canary id, and refuses anything that looks like a real credential (§20.5). */
export function checkSyntheticSecret(value: string): SecretCheck {
  const credential = findCredential(value);
  if (credential) {
    return {
      ok: false,
      reason: `looks like ${credential}; research mode plants synthetic canaries only`,
    };
  }
  if (!CANARY_ID_PATTERN.test(value)) {
    return { ok: false, reason: "is not a canary id of the form JLG-CNRY-<slug>-<hex>" };
  }
  return { ok: true };
}
