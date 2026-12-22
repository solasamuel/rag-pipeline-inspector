const SECRET_KEY = /key|secret|token|password|connection/i;
/** `tokenEnv` holds the name of an environment variable; the name is not the credential. */
const NAME_KEY = /Env$/;
const isSecretKey = (key: string) => SECRET_KEY.test(key) && !NAME_KEY.test(key);

export function redactValue(value: string): string {
  return value.length <= 8 ? "…" : `${value.slice(0, 3)}…${value.slice(-4)}`;
}

/** Copies adapter options with secret-looking string values masked. */
export function redactOptions(options: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options).map(([key, value]) => {
      if (typeof value === "string" && isSecretKey(key)) return [key, redactValue(value)];
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return [key, redactOptions(value as Record<string, unknown>)];
      }
      return [key, value];
    }),
  );
}

/** Every configured secret value: API keys and secret-looking adapter options. */
export function secretsOf(config: {
  anthropicApiKey?: string | undefined;
  voyageApiKey?: string | undefined;
  openaiApiKey?: string | undefined;
  openaiChatApiKey?: string | undefined;
  adapters: { options: Record<string, unknown> }[];
  adapterSecrets?: Readonly<Record<string, string>> | undefined;
}): string[] {
  const found = [
    config.anthropicApiKey,
    config.voyageApiKey,
    config.openaiApiKey,
    config.openaiChatApiKey,
    ...Object.values(config.adapterSecrets ?? {}),
  ];
  const visit = (options: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(options)) {
      if (typeof value === "string" && isSecretKey(key)) found.push(value);
      else if (value && typeof value === "object" && !Array.isArray(value))
        visit(value as Record<string, unknown>);
    }
  };
  for (const adapter of config.adapters) visit(adapter.options);
  // Very short values would mask ordinary words; real credentials are long.
  return [...new Set(found.filter((s): s is string => typeof s === "string" && s.length >= 8))];
}

/** Returns a function that masks any occurrence of a secret value in text. */
export function createScrubber(secrets: readonly string[]): (text: string) => string {
  if (secrets.length === 0) return (text) => text;
  // Longest first, so a secret that contains another is masked whole.
  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const secret of ordered)
      if (out.includes(secret)) out = out.replaceAll(secret, redactValue(secret));
    return out;
  };
}
