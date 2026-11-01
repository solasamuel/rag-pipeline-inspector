/** Approximate token count (~4 characters per token). Always labelled "≈" in the UI. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Input context windows (tokens), per the Claude models overview. */
export const CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  "claude-fable-5-1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-opus-5-5": 1_000_000,
  "claude-opus-5": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  "claude-sonnet-5": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-haiku-5-5": 1_000_000,
  "claude-haiku-4-5": 200_000,
};

/** Unknown models get the smallest current window, so the gauge warns early rather than late. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

export const CONTEXT_WARNING_FRACTION = 0.8;

export function contextWindowFor(model: string): number {
  return CONTEXT_WINDOWS[model] ?? DEFAULT_CONTEXT_WINDOW;
}

export function contextUsage(tokens: number, model: string) {
  const window = contextWindowFor(model);
  const fraction = tokens / window;
  return { window, fraction, warn: fraction > CONTEXT_WARNING_FRACTION };
}
