import { HttpEmbeddingProvider, resolveDimensions } from "./http";
import type { HttpProviderOptions } from "./http";

const OPENAI_BASE_URL = "https://api.openai.com/v1";

const OPENAI_DIMENSIONS: Record<string, number> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
};

export interface OpenAICompatibleOptions extends HttpProviderOptions {
  model: string;
  apiKey?: string;
  dimensions?: number;
  /** Any OpenAI-compatible endpoint, e.g. http://localhost:11434/v1 for Ollama. */
  baseURL?: string;
}

export class OpenAICompatibleEmbeddingProvider extends HttpEmbeddingProvider {
  readonly id: string;
  private readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly baseURL: string;

  constructor(options: OpenAICompatibleOptions) {
    super(
      "openai",
      resolveDimensions("openai", options.model, OPENAI_DIMENSIONS, options.dimensions),
      options,
      {
        baseURL: options.baseURL ?? OPENAI_BASE_URL,
        authorization: options.apiKey ? `Bearer ${options.apiKey}` : undefined,
      },
    );
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.baseURL = (options.baseURL ?? OPENAI_BASE_URL).replace(/\/+$/, "");
    this.id = `openai:${options.model}`;
  }

  protected configurationProblem() {
    // Local OpenAI-compatible servers usually need no key.
    if (this.apiKey || this.baseURL !== OPENAI_BASE_URL) return undefined;
    return "Set OPENAI_API_KEY, or choose another provider with RPI_EMBEDDINGS.";
  }

  protected buildRequest(texts: string[]) {
    return {
      url: `${this.baseURL}/embeddings`,
      body: { input: texts, model: this.model },
    };
  }
}
