import { HttpEmbeddingProvider, resolveDimensions } from "./http";
import type { HttpProviderOptions } from "./http";
import type { EmbeddingKind } from "./provider";

const VOYAGE_DIMENSIONS: Record<string, number> = {
  "voyage-3.5": 1024,
  "voyage-3.5-lite": 1024,
  "voyage-3-large": 1024,
  "voyage-3": 1024,
  "voyage-3-lite": 512,
  "voyage-code-3": 1024,
  "voyage-finance-2": 1024,
  "voyage-law-2": 1024,
};

export interface VoyageOptions extends HttpProviderOptions {
  model: string;
  apiKey?: string;
  dimensions?: number;
  baseURL?: string;
}

const VOYAGE_BASE_URL = "https://api.voyageai.com/v1";

/** Voyage AI — Anthropic's recommended embeddings provider. */
export class VoyageEmbeddingProvider extends HttpEmbeddingProvider {
  readonly id: string;
  private readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly baseURL: string;

  constructor(options: VoyageOptions) {
    super(
      "voyage",
      resolveDimensions("voyage", options.model, VOYAGE_DIMENSIONS, options.dimensions),
      options,
      {
        baseURL: options.baseURL ?? VOYAGE_BASE_URL,
        authorization: options.apiKey ? `Bearer ${options.apiKey}` : undefined,
      },
    );
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.baseURL = (options.baseURL ?? VOYAGE_BASE_URL).replace(/\/+$/, "");
    this.id = `voyage:${options.model}`;
  }

  protected configurationProblem() {
    return this.apiKey
      ? undefined
      : "Set VOYAGE_API_KEY, or choose another provider with RPI_EMBEDDINGS.";
  }

  protected buildRequest(texts: string[], kind: EmbeddingKind) {
    return {
      url: `${this.baseURL}/embeddings`,
      body: { input: texts, model: this.model, input_type: kind },
    };
  }
}
