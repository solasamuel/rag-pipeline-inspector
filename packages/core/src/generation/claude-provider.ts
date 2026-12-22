import type { ClaudeClient, GenerateInput, GenerateResult } from "./claude-client";
import { modelOfProviderId } from "./provider";
import type { GenerationProvider, StructuredCaller } from "./provider";

/**
 * The Claude path behind the provider interface (D-28): every call goes to the wrapped
 * ClaudeClient unchanged, so requests, streaming, errors and tool use stay exactly as before.
 */
export class ClaudeGenerationProvider implements GenerationProvider {
  readonly id: string;
  /** Claude's API is a public endpoint (ARCHITECTURE §12.8.1). */
  readonly endpointClass = "public" as const;
  readonly structured: StructuredCaller;

  constructor(
    readonly client: ClaudeClient,
    model: string,
  ) {
    this.id = `claude:${modelOfProviderId(model, "claude")}`;
    this.structured = {
      kind: "anthropic-tool",
      call: async (input) => {
        const { toolInput, stopReason } = await client.callTool(input);
        return { output: toolInput, stopReason };
      },
    };
  }

  get configured(): boolean {
    return this.client.configured;
  }

  generate(input: GenerateInput): Promise<GenerateResult> {
    return this.client.generate({ ...input, model: modelOfProviderId(input.model, "claude") });
  }
}
