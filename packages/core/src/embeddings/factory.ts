import { EmbeddingError } from "@rpi/shared";
import { FakeEmbeddingProvider } from "./fake";
import type { HttpProviderOptions } from "./http";
import { OpenAICompatibleEmbeddingProvider } from "./openai-compatible";
import type { EmbeddingProvider } from "./provider";
import { VoyageEmbeddingProvider } from "./voyage";

export interface EmbeddingProviderSettings extends HttpProviderOptions {
  voyageApiKey?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  dimensions?: number;
}

/** Creates a provider from an id such as "voyage:voyage-3.5", "openai:text-embedding-3-small" or "fake:256". */
export function createEmbeddingProvider(
  id: string,
  settings: EmbeddingProviderSettings,
): EmbeddingProvider {
  const separator = id.indexOf(":");
  const kind = separator === -1 ? id : id.slice(0, separator);
  const model = separator === -1 ? "" : id.slice(separator + 1);
  const { voyageApiKey, openaiApiKey, openaiBaseUrl, dimensions, ...http } = settings;

  switch (kind) {
    case "voyage":
      return new VoyageEmbeddingProvider({ ...http, model, apiKey: voyageApiKey, dimensions });
    case "openai":
      return new OpenAICompatibleEmbeddingProvider({
        ...http,
        model,
        apiKey: openaiApiKey,
        baseURL: openaiBaseUrl,
        dimensions,
      });
    case "fake":
      return new FakeEmbeddingProvider(model ? Number(model) : (dimensions ?? 256));
    default:
      throw new EmbeddingError(
        "EMBEDDING_FAILED",
        `Unknown embedding provider "${id}". Supported: voyage:<model>, openai:<model>, fake:<dimensions>`,
        {
          hint: "Set RPI_EMBEDDINGS (or an adapter's embeddingProvider) to a supported provider id.",
        },
      );
  }
}
