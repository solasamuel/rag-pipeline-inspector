import { loadConfig } from "../src/config";
import { createRuntime } from "../src/runtime";
import { createApp } from "../src/app";

/** An app wired exactly like production, in test mode (fake embeddings, fixture Claude transport). */
export function testApp(env: Record<string, string> = {}, file: Record<string, unknown> = {}) {
  const { config } = loadConfig({
    argv: [],
    env: { RPI_TEST_MODE: "1", ...env },
    cwd: new URL("../../../", import.meta.url).pathname,
    readFile: (p) =>
      p.endsWith("rag-inspector.config.json") && Object.keys(file).length
        ? JSON.stringify(file)
        : undefined,
  });
  const runtime = createRuntime(config);
  return { app: createApp({ config, ...runtime }), config, runtime };
}

export const postJson = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

/** Test-only: bodies are asserted structurally, so loose typing keeps assertions readable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const readJson = async (res: Response): Promise<any> => res.json();
