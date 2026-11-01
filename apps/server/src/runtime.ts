import { readFile } from "node:fs/promises";
import {
  AdapterRegistry,
  ChromaAdapter,
  ClaudeClient,
  InMemoryAdapter,
  SupabaseAdapter,
  createEmbeddingProvider,
} from "@rpi/core";
import type { AdapterConfig } from "@rpi/shared";
import type { Config } from "./config";
import { createTestModeClaudeFetch } from "./test-mode";

export interface Runtime {
  registry: AdapterRegistry;
  claude: ClaudeClient;
}

/** Wires adapters, embeddings and the Claude client from configuration. */
export function createRuntime(config: Config): Runtime {
  const embeddingsFor = (adapter: AdapterConfig) =>
    createEmbeddingProvider(
      config.testMode ? "fake:256" : (adapter.embeddingProvider ?? config.embeddings),
      {
        voyageApiKey: config.voyageApiKey,
        openaiApiKey: config.openaiApiKey,
        openaiBaseUrl: config.openaiBaseUrl,
        timeoutMs: config.timeouts.searchMs,
      },
    );

  const registry = new AdapterRegistry(config.adapters, {
    "in-memory": (adapter) =>
      new InMemoryAdapter({
        embeddings: embeddingsFor(adapter),
        readFile: (p) => readFile(p, "utf8"),
        cwd: config.baseDir,
      }),
    chroma: (adapter) => new ChromaAdapter({ embeddings: embeddingsFor(adapter) }),
    supabase: (adapter) => new SupabaseAdapter({ embeddings: embeddingsFor(adapter) }),
  });

  const claude = new ClaudeClient({
    apiKey: config.testMode ? "test-mode" : config.anthropicApiKey,
    timeoutMs: config.timeouts.generationMs,
    ...(config.testMode ? { fetch: createTestModeClaudeFetch(), maxRetries: 0 } : {}),
  });

  return { registry, claude };
}
