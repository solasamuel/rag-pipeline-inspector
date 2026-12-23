import {
  attributionStatus,
  mergeAttributions,
  segmentSentences,
  shouldRunLlmPass,
  substringPass,
} from "@rpi/shared";
import type { Attribution, AttributionOptions, AttributionStatus } from "@rpi/shared";
import type { ToolCaller } from "../generation";
import { runLlmPass } from "./llm-pass";

export interface AttributeInput {
  /** The generated response. */
  text: string;
  /** Included chunks in injection order: Attribution.chunkIndex indexes this list. */
  chunks: readonly { id: string; text: string; score: number; source: string }[];
  options: AttributionOptions;
  /** Model for the Claude pass. */
  model: string;
  /** Absent when no Claude client is configured: the Claude pass is unavailable. */
  caller?: ToolCaller;
  minMatch?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  traceId?: string;
  /** Added when pass 2 ran, e.g. on a local model (§19.4). */
  pass2Warning?: string;
}

export interface AttributeResult {
  attribution: Attribution[];
  status: AttributionStatus;
  warnings: string[];
}

const QUOTES_ONLY = "showing direct quotes only.";

/** Substring pass, then the Claude pass where the trigger rules call for it. Never throws. */
export async function attributeResponse(input: AttributeInput): Promise<AttributeResult> {
  const { options } = input;
  if (!options.enabled) return { attribution: [], status: "skipped", warnings: [] };

  const sentences = segmentSentences(input.text);
  const pass1 = substringPass(sentences, input.chunks, {
    ...(input.minMatch ? { minMatch: input.minMatch } : {}),
  });
  const statusFor = (llmPass: "not-run" | "succeeded" | "failed") =>
    attributionStatus({
      enabled: true,
      generated: true,
      mode: options.llmPass,
      sentences: sentences.length,
      pass1Attributed: pass1.filter((a) => a.method === "substring").length,
      llmPass,
    });

  // With nothing injected, every sentence is model knowledge: no Claude pass needed.
  if (input.chunks.length === 0 || !shouldRunLlmPass(options.llmPass, pass1)) {
    return { attribution: pass1, status: statusFor("not-run"), warnings: [] };
  }
  if (!input.caller) {
    return {
      attribution: pass1,
      status: statusFor("failed"),
      warnings: [`Claude attribution pass unavailable; ${QUOTES_ONLY}`],
    };
  }
  try {
    const pass2 = await runLlmPass(input.caller, {
      sentences,
      chunks: input.chunks,
      model: input.model,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.traceId !== undefined ? { traceId: input.traceId } : {}),
    });
    return {
      attribution: mergeAttributions(
        pass1,
        pass2,
        input.chunks.map((c) => c.id),
      ),
      status: statusFor("succeeded"),
      warnings: input.pass2Warning ? [input.pass2Warning] : [],
    };
  } catch (error) {
    return {
      attribution: pass1,
      status: statusFor("failed"),
      warnings: [`Claude attribution pass failed (${(error as Error).message}); ${QUOTES_ONLY}`],
    };
  }
}
