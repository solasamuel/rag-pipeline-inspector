import { GenerationError } from "@rpi/shared";
import type { EndpointClass } from "@rpi/shared";
import { classifyEndpoint } from "../net";
import type { GenerateInput, GenerateResult } from "./claude-client";
import { modelOfProviderId } from "./provider";
import type { GenerationProvider } from "./provider";

/** `generationProviders["openai-chat"]` in the config file (ARCHITECTURE §19.2). */
export interface OpenAiChatSettings {
  /** The endpoint, including /v1. */
  baseURL: string;
  /** Deadline for one generation call. Default 600 s (§19.2.3). */
  timeoutMs?: number;
  /** Used when the server does not report one (§19.3). */
  contextWindow?: number;
  /** Header that carries the run id (§12.8.5). */
  traceHeader?: string;
  /** Fixed x- headers; values are configuration, never content. */
  extraHeaders?: Record<string, string>;
  /** From RPI_OPENAI_CHAT_API_KEY only. */
  apiKey?: string;
  /** Host names the operator declares private (§12.8.1). */
  privateHosts?: readonly string[];
  insecureHttpHosts?: readonly string[];
  /** Transport override for tests; requests still go through the outbound guard. */
  fetch?: typeof globalThis.fetch;
}

/** An OpenAI-compatible /v1/chat/completions endpoint such as llama-server (§19.2). */
export class OpenAiChatProvider implements GenerationProvider {
  readonly id: string;
  readonly model: string;
  readonly endpointClass: EndpointClass;
  readonly configured = true;

  constructor(
    readonly settings: OpenAiChatSettings,
    model: string,
  ) {
    this.model = modelOfProviderId(model, "openai-chat");
    this.id = `openai-chat:${this.model}`;
    this.endpointClass = classifyEndpoint(settings.baseURL, settings.privateHosts ?? []);
  }

  generate(_input: GenerateInput): Promise<GenerateResult> {
    return Promise.reject(
      new GenerationError("GENERATION_FAILED", "The openai-chat provider cannot generate yet"),
    );
  }
}
