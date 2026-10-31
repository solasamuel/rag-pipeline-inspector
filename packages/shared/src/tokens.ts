/** Approximate token count (~4 characters per token). Always labelled "≈" in the UI. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
