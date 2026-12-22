import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  AdapterRegistry,
  ChromaAdapter,
  ClaudeClient,
  EmbeddingCache,
  FileDirectoryAdapter,
  InMemoryAdapter,
  SupabaseAdapter,
  createEmbeddingProvider,
} from "@rpi/core";
import type { EmbeddingProvider, VectorStoreAdapter } from "@rpi/core";
import type { AdapterConfig } from "@rpi/shared";
import type { Config } from "./config";
import { createTestModeClaudeFetch } from "./test-mode";

export interface Runtime {
  registry: AdapterRegistry;
  claude: ClaudeClient;
  cache: EmbeddingCache;
}

/**
 * Adds a transport warning to every search of an adapter, e.g. when its embedding endpoint is
 * plain http to a host the operator listed in insecureHttpHosts (ARCHITECTURE §12.8.2).
 */
export function withTransportWarning(
  adapter: VectorStoreAdapter,
  warning: string | undefined,
): VectorStoreAdapter {
  if (!warning) return adapter;
  const search = adapter.search.bind(adapter);
  adapter.search = (query, options, context) => {
    context?.warn(warning);
    return search(query, options, context);
  };
  return adapter;
}

/** Wires adapters, embeddings and the Claude client from configuration. */
export function createRuntime(
  config: Config,
  log: (message: string) => void = (message) => console.warn(message),
): Runtime {
  const cacheDir = isAbsolute(config.cacheDir)
    ? config.cacheDir
    : resolve(config.baseDir, config.cacheDir);
  const cache = new EmbeddingCache({ path: join(cacheDir, "embeddings-cache.json"), warn: log });

  const embeddingsFor = (adapter: AdapterConfig) =>
    createEmbeddingProvider(
      config.testMode ? "fake:256" : (adapter.embeddingProvider ?? config.embeddings),
      {
        voyageApiKey: config.voyageApiKey,
        openaiApiKey: config.openaiApiKey,
        openaiBaseUrl: config.openaiBaseUrl,
        timeoutMs: config.timeouts.searchMs,
        insecureHttpHosts: config.insecureHttpHosts,
      },
    );

  /** Builds a vector store adapter around its embedding provider. */
  const vectorStore =
    (build: (embeddings: EmbeddingProvider) => VectorStoreAdapter) => (adapter: AdapterConfig) => {
      const embeddings = embeddingsFor(adapter);
      return withTransportWarning(build(embeddings), embeddings.transportWarning);
    };

  const registry = new AdapterRegistry(config.adapters, {
    "in-memory": vectorStore(
      (embeddings) =>
        new InMemoryAdapter({
          embeddings,
          readFile: (p) => readFile(p, "utf8"),
          cwd: config.baseDir,
        }),
    ),
    chroma: vectorStore((embeddings) => new ChromaAdapter({ embeddings })),
    supabase: vectorStore((embeddings) => new SupabaseAdapter({ embeddings })),
    "file-directory": vectorStore(
      (embeddings) => new FileDirectoryAdapter({ embeddings, cache, cwd: config.baseDir }),
    ),
  });

  const claude = new ClaudeClient({
    apiKey: config.testMode ? "test-mode" : config.anthropicApiKey,
    timeoutMs: config.timeouts.generationMs,
    ...(config.testMode ? { fetch: createTestModeClaudeFetch(), maxRetries: 0 } : {}),
  });

  return { registry, claude, cache };
}
