import { loadConfig } from "../src/config";
import { createRuntime } from "../src/runtime";
import type { RuntimeOverrides } from "../src/runtime";
import { createApp } from "../src/app";
import { createLogger } from "../src/logger";

/** An app wired exactly like production, in test mode (fake embeddings, fixture Claude transport). */
export function testApp(
  env: Record<string, string> = {},
  file: Record<string, unknown> = {},
  overrides: RuntimeOverrides = {},
  logger?: ReturnType<typeof createLogger>,
) {
  const { config } = loadConfig({
    argv: [],
    env: { RPI_TEST_MODE: "1", ...env },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) =>
      p.endsWith("rag-inspector.config.json") && Object.keys(file).length
        ? JSON.stringify(file)
        : undefined,
  });
  const runtime = createRuntime(config, undefined, overrides);
  return { app: createApp({ config, ...runtime, ...(logger ? { logger } : {}) }), config, runtime };
}

export const postJson = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

/** Test-only: bodies are asserted structurally, so loose typing keeps assertions readable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const readJson = async (res: Response): Promise<any> => res.json();

/** Collects a logger's JSON lines. */
export function captureLogs(options: Partial<Parameters<typeof createLogger>[0]> = {}) {
  const lines: string[] = [];
  const logger = createLogger({
    level: "info",
    destination: { write: (line: string) => void lines.push(line) },
    ...options,
  });
  return {
    logger,
    text: () => lines.join(""),
    entries: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}
