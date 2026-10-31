const SECRET_KEY = /key|secret|token|password|connection/i;

export function redactValue(value: string): string {
  return value.length <= 8 ? "…" : `${value.slice(0, 3)}…${value.slice(-4)}`;
}

/** Copies adapter options with secret-looking string values masked. */
export function redactOptions(options: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options).map(([key, value]) => {
      if (typeof value === "string" && SECRET_KEY.test(key)) return [key, redactValue(value)];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return [key, redactOptions(value as Record<string, unknown>)];
      }
      return [key, value];
    }),
  );
}
