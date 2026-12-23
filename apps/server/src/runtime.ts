import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  AdapterRegistry,
  ChromaAdapter,
  ClaudeClient,
  EmbeddingCache,
  FileDirectoryAdapter,
  InMemoryAdapter,
  RemotePipelineAdapter,
  SupabaseAdapter,
  createEmbeddingProvider,
} from "@rpi/core";
import { createFakeOpenAiChat, createFakeRemotePipeline } from "@rpi/testing";
import type { EmbeddingProvider, OpenAiChatSettings, VectorStoreAdapter } from "@rpi/core";
import type { AdapterConfig } from "@rpi/shared";
import type { Config } from "./config";
import { TEST_MODE_REMOTE_TOKEN, createTestModeClaudeFetch } from "./test-mode";

export interface Runtime {
  registry: AdapterRegistry;
  claude: ClaudeClient;
  cache: EmbeddingCache;
  /** Settings of the OpenAI-compatible generation provider, when it is configured (§19.2). */
  openaiChat?: OpenAiChatSettings;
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

/** Seams for tests, and the inspector version for outbound User-Agent headers. */
export interface RuntimeOverrides {
  /** Transport for every remote-pipeline adapter; takes precedence over test mode's fake. */
  remoteFetch?: typeof fetch;
  /** Transport for the Claude client; takes precedence over test mode's offline transport. */
  claudeFetch?: typeof fetch;
  /** Transport for the OpenAI-compatible generation provider; still behind the outbound guard. */
  openaiChatFetch?: typeof fetch;
  embeddingsFor?: (adapter: AdapterConfig) => EmbeddingProvider;
  version?: string;
}

/** Wires adapters, embeddings and the Claude client from configuration. */
export function createRuntime(
  config: Config,
  log: (message: string) => void = (message) => console.warn(message),
  overrides: RuntimeOverrides = {},
): Runtime {
  const cacheDir = isAbsolute(config.cacheDir)
    ? config.cacheDir
    : resolve(config.baseDir, config.cacheDir);
  const cache = new EmbeddingCache({ path: join(cacheDir, "embeddings-cache.json"), warn: log });

  const embeddingsFor =
    overrides.embeddingsFor ??
    ((adapter: AdapterConfig) =>
      createEmbeddingProvider(
        config.testMode ? "fake:256" : (adapter.embeddingProvider ?? config.embeddings),
        {
          voyageApiKey: config.voyageApiKey,
          openaiApiKey: config.openaiApiKey,
          openaiBaseUrl: config.openaiBaseUrl,
          timeoutMs: config.timeouts.searchMs,
          insecureHttpHosts: config.insecureHttpHosts,
          ...(overrides.version ? { version: overrides.version } : {}),
        },
      ));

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
    // No embedding provider: the remote side embeds the query (§18.4).
    "remote-pipeline": (adapter) => {
      const testFake =
        !overrides.remoteFetch && config.testMode
          ? createFakeRemotePipeline({ token: TEST_MODE_REMOTE_TOKEN })
          : undefined;
      const token = testFake ? TEST_MODE_REMOTE_TOKEN : config.adapterSecrets?.[adapter.id];
      const tokenProblem = testFake ? undefined : config.adapterSecretProblems?.[adapter.id];
      return new RemotePipelineAdapter({
        token,
        ...(tokenProblem ? { tokenProblem } : {}),
        ...(overrides.remoteFetch || testFake
          ? { fetch: overrides.remoteFetch ?? testFake!.fetch }
          : {}),
        searchTimeoutMs: config.timeouts.searchMs,
        insecureHttpHosts: config.insecureHttpHosts,
        ...(overrides.version ? { version: overrides.version } : {}),
      });
    },
  });

  const claude = new ClaudeClient({
    apiKey: config.testMode ? "test-mode" : config.anthropicApiKey,
    timeoutMs: config.timeouts.generationMs,
    ...(config.testMode ? { fetch: createTestModeClaudeFetch(), maxRetries: 0 } : {}),
    ...(overrides.claudeFetch ? { fetch: overrides.claudeFetch, maxRetries: 0 } : {}),
  });

  const chat = config.generationProviders["openai-chat"];
  // Test mode answers an openai-chat provider from the in-process fake, offline; its /props
  // reports the configured contextWindow so a journey can reach the window (§19.7).
  const chatFetch =
    overrides.openaiChatFetch ??
    (config.testMode && chat
      ? createFakeOpenAiChat({
          nCtx: chat.contextWindow ?? 4096,
          script: {
            deltas: ["This answer comes ", "from the local test model."],
            structured: { attributions: [] },
          },
        }).fetch
      : undefined);
  const openaiChat: OpenAiChatSettings | undefined = chat && {
    baseURL: chat.baseURL,
    timeoutMs: chat.timeoutMs,
    ...(chat.contextWindow !== undefined ? { contextWindow: chat.contextWindow } : {}),
    ...(chat.traceHeader !== undefined ? { traceHeader: chat.traceHeader } : {}),
    extraHeaders: chat.extraHeaders,
    ...(config.openaiChatApiKey ? { apiKey: config.openaiChatApiKey } : {}),
    privateHosts: config.privateHosts,
    insecureHttpHosts: config.insecureHttpHosts,
    ...(overrides.version ? { version: overrides.version } : {}),
    ...(chatFetch ? { fetch: chatFetch } : {}),
  };

  return { registry, claude, cache, ...(openaiChat ? { openaiChat } : {}) };
}
