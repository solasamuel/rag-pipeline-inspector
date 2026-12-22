import { GenerationError } from "@rpi/shared";
import { ClaudeClient } from "./claude-client";
import { ClaudeGenerationProvider } from "./claude-provider";
import { OpenAiChatProvider } from "./openai-chat-provider";
import type { OpenAiChatSettings } from "./openai-chat-provider";
import type { GenerationProvider } from "./provider";

export interface GenerationProviderSettings {
  /** The shared Claude client; an unconfigured one when omitted. */
  claude?: ClaudeClient;
  /** `generationProviders["openai-chat"]`; absent means that provider is not configured. */
  openaiChat?: OpenAiChatSettings;
}

export const SUPPORTED_GENERATION_IDS =
  "claude:<model>, openai-chat:<model>, or a bare Claude model id";

/**
 * Resolves a provider id such as "claude:claude-sonnet-5-5" or "openai-chat:qwen3.5-4b". An id
 * without a kind prefix is a Claude model id, so release 0.1.0 configuration is unchanged (§19.1).
 */
export function createGenerationProvider(
  id: string,
  settings: GenerationProviderSettings,
): GenerationProvider {
  const separator = id.indexOf(":");
  const kind = separator === -1 ? "claude" : id.slice(0, separator);
  const model = separator === -1 ? id : id.slice(separator + 1);

  switch (kind) {
    case "claude":
      return new ClaudeGenerationProvider(settings.claude ?? new ClaudeClient({}), model);
    case "openai-chat":
      if (!settings.openaiChat) {
        throw new GenerationError("GENERATION_FAILED", "openai-chat is not configured", {
          hint: 'Set generationProviders["openai-chat"].baseURL in the config file.',
        });
      }
      return new OpenAiChatProvider(settings.openaiChat, model);
    default:
      throw new GenerationError(
        "GENERATION_FAILED",
        `Unknown generation provider "${id}". Supported: ${SUPPORTED_GENERATION_IDS}`,
        { hint: "Set model (or RPI_MODEL) to a supported provider id." },
      );
  }
}
