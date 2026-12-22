import type { PackDropReason, PackRule, StageDescriptor, StageHit } from "@rpi/shared";

/** What a remote pipeline's health document says about it, in neutral form (ARCHITECTURE §18.3). */
export interface RemoteHealth {
  apiVersion: string;
  indexVersion: string;
  stages: StageDescriptor[];
  fusion: { method: "rrf"; k?: number; boosts: string[] };
  pack: PackRule;
  budget: { unit: "tokens"; default: number; min: number; max: number };
  embeddingModel?: string;
  tokeniser?: string;
  /** "seeded-test" for a research instance. */
  corpus?: { kind: string; id: string };
}

export interface RemoteCandidate {
  id: string;
  text: string;
  path: string;
  headingPath: string[];
  tags: string[];
  hash: string;
  tokens: number;
  hits: StageHit[];
  fusion: { base: number; boosts: { name: string; value: number }[]; final: number };
  pack:
    | { decision: "packed"; order: number; runningTotal: number }
    | { decision: "dropped"; reason: PackDropReason; remoteReason: string };
}

/** One search response, in neutral form. Candidates are in the order the remote side fused them. */
export interface RemotePipelineResult {
  apiVersion: string;
  indexVersion: string;
  query: string;
  budgetTokens: number;
  tokensUsed: number;
  /** Candidates per stage, as returned. */
  stageCounts: Record<string, number>;
  candidates: RemoteCandidate[];
}

/** The response does not match the profile, or contradicts itself so the payload would be wrong. */
export class RemoteProtocolError extends Error {
  override name = "RemoteProtocolError";

  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

/**
 * Everything specific to one remote API (ARCHITECTURE §18.3). Paths are constants and never
 * built from input. Parsers throw RemoteProtocolError; problems that leave the payload correct
 * are passed to `warn` instead.
 */
export interface RemotePipelineProfile {
  readonly id: string;
  readonly apiMajor: string;
  readonly paths: { readonly health: string; readonly search: string };
  /** Reads only the reported version, so a different major is named before the schema is applied. */
  apiVersionOf(json: unknown): string | undefined;
  buildSearchBody(query: string, budgetTokens: number | undefined): unknown;
  parseHealth(json: unknown): RemoteHealth;
  parseSearch(json: unknown, warn: (message: string) => void): RemotePipelineResult;
}
