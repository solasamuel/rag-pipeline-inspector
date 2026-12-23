import { AdapterError, ValidationError, normaliseFused, repackConformance } from "@rpi/shared";
import type {
  AdapterConfig,
  ChunkProvenance,
  ErrorCode,
  RetrievalPipelineInfo,
  RetrievedChunk,
  SearchOptions,
} from "@rpi/shared";
import { EndpointError } from "../net/endpoint";
import { GuardedFetchError, createGuardedFetch } from "../net/guarded-fetch";
import type { GuardedFetch, GuardedResponse } from "../net/guarded-fetch";
import { REMOTE_PROFILES, RemoteProtocolError, getRemoteProfile } from "./profiles";
import type { RemoteHealth, RemotePipelineProfile, RemotePipelineResult } from "./profiles";
import { MIN_CREDENTIAL_LENGTH, remotePipelineOptionsSchema } from "./remote-pipeline-options";
import type { RemotePipelineOptions } from "./remote-pipeline-options";
import type {
  AdapterCapabilities,
  ContentEgressRule,
  SearchContext,
  VectorStoreAdapter,
} from "./types";

/** No embeddings member: the remote side embeds the query (ARCHITECTURE §18.4). */
export interface RemotePipelineAdapterDeps {
  /** The value of the variable `tokenEnv` names, resolved at startup; never in options. */
  token: string | undefined;
  /** Why the token was not accepted at startup, e.g. too short; the value itself is never passed. */
  tokenProblem?: string;
  fetch?: typeof fetch;
  /** timeouts.searchMs: the default and ceiling of options.timeoutMs. */
  searchTimeoutMs?: number;
  insecureHttpHosts?: readonly string[];
  /** Inspector version, for the User-Agent. */
  version?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

const DEFAULT_SEARCH_TIMEOUT_MS = 30_000;
const MAX_TOP_K = 50;
const SNIPPET_CHARS = 200;
const FUSION_TOLERANCE = 1e-9;

type Phase = "connect" | "search";

interface Connection {
  options: RemotePipelineOptions;
  profile: RemotePipelineProfile;
  guard: GuardedFetch;
  health: RemoteHealth;
  indexVersion: string;
}

const majorOf = (version: string) => version.split(".")[0] ?? version;

/**
 * Inspects a remote retrieval pipeline through its inspection API (ARCHITECTURE §18.3). The
 * remote side embeds the query, searches, fuses and packs to a token budget; this adapter maps
 * its own account of that to chunks with provenance. Packed chunks are accepted, dropped chunks
 * rejected. Searches are never retried: the remote side may be a small machine, and a diagnostic
 * tool should surface a failure rather than double the load.
 */
export class RemotePipelineAdapter implements VectorStoreAdapter {
  readonly kind = "remote-pipeline" as const;
  name = "Remote pipeline";
  private connection: Connection | undefined;

  get contentEgress(): ContentEgressRule | undefined {
    return this.connection?.options.generation;
  }

  constructor(private readonly deps: RemotePipelineAdapterDeps) {}

  private error(code: ErrorCode, message: string, hint?: string, cause?: unknown) {
    return new AdapterError(code, message, {
      adapterKind: this.kind,
      ...(hint ? { hint } : {}),
      ...(cause ? { cause } : {}),
    });
  }

  async connect(config: AdapterConfig): Promise<void> {
    const fail = (message: string, hint?: string) =>
      this.error("ADAPTER_CONNECT_FAILED", `Adapter "${config.id}": ${message}`, hint);
    const profileId = (config.options as { profile?: unknown }).profile;
    const profile = typeof profileId === "string" ? getRemoteProfile(profileId) : undefined;
    if (!profile) {
      throw fail(
        `unknown profile ${JSON.stringify(profileId)}. Available: ${Object.keys(REMOTE_PROFILES).join(", ")}`,
      );
    }
    const parsed = remotePipelineOptionsSchema({
      searchTimeoutMs: this.deps.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS,
      insecureHttpHosts: this.deps.insecureHttpHosts ?? [],
    }).safeParse(config.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw fail(`options.${issue.path.join(".")}: ${issue.message}`);
    }
    const options = parsed.data;
    const { token } = this.deps;
    if (token === undefined || token.length < MIN_CREDENTIAL_LENGTH) {
      throw fail(
        token === undefined
          ? (this.deps.tokenProblem ?? `${options.tokenEnv} is not set`)
          : `${options.tokenEnv} must be at least ${MIN_CREDENTIAL_LENGTH} characters`,
        `Set ${options.tokenEnv} in the environment that starts the inspector`,
      );
    }

    let guard: GuardedFetch;
    try {
      guard = createGuardedFetch({
        baseUrl: options.url,
        maxResponseBytes: options.maxResponseBytes,
        timeoutMs: options.timeoutMs,
        authorization: `Bearer ${token}`,
        insecureHttpHosts: this.deps.insecureHttpHosts ?? [],
        ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
        ...(options.traceHeader ? { traceHeader: options.traceHeader } : {}),
        ...(this.deps.version ? { version: this.deps.version } : {}),
        ...(this.deps.env ? { env: this.deps.env } : {}),
      });
    } catch (error) {
      if (error instanceof GuardedFetchError || error instanceof EndpointError) {
        throw fail(error.message);
      }
      throw error;
    }

    const draft = { options, profile, guard };
    const json = await this.call(draft, "connect", { path: profile.paths.health });
    this.checkVersion(draft, "connect", json);
    const health = this.parse("connect", () => profile.parseHealth(json));
    this.connection = { ...draft, health, indexVersion: health.indexVersion };
    this.name = `Remote pipeline (${profile.id})`;
  }

  /** The corpus the connected instance declares in its health document, if any (§20.1). */
  declaredCorpus(): { kind: string; id: string } | undefined {
    return this.connection?.health.corpus;
  }

  capabilities(): AdapterCapabilities {
    const health = this.connection?.health;
    return {
      nativeMetric: "rank_fusion",
      supportsRejected: true,
      maxTopK: MAX_TOP_K,
      queryEmbedding: "remote",
      selection: "budget",
      ...(health ? { budget: health.budget, stages: health.stages } : {}),
    };
  }

  async search(
    query: string,
    options: SearchOptions,
    context?: SearchContext,
  ): Promise<RetrievedChunk[]> {
    const connection = this.connection;
    if (!connection) {
      throw this.error("RETRIEVAL_FAILED", "The remote pipeline adapter is not connected");
    }
    const { profile, health } = connection;
    const { budgetTokens } = options;
    if (
      budgetTokens !== undefined &&
      (budgetTokens < health.budget.min || budgetTokens > health.budget.max)
    ) {
      throw new ValidationError(
        `budgetTokens must be between ${health.budget.min} and ${health.budget.max} for this pipeline; got ${budgetTokens}`,
      );
    }
    const warn = (message: string) => context?.warn(message);
    if (connection.guard.insecureWarning) warn(connection.guard.insecureWarning);

    const json = await this.call(connection, "search", {
      path: profile.paths.search,
      body: profile.buildSearchBody(query, budgetTokens),
      ...(context?.signal ? { signal: context.signal } : {}),
      ...(context?.traceId !== undefined ? { traceId: context.traceId } : {}),
    });
    this.checkVersion(connection, "search", json);
    const result = this.parse("search", () => profile.parseSearch(json, warn));
    this.crossCheck(connection, query, budgetTokens, result, warn);

    const ordered = result.candidates
      .map((candidate, index) => ({ candidate, index }))
      .sort((a, b) => b.candidate.fusion.final - a.candidate.fusion.final || a.index - b.index)
      .map(({ candidate }) => candidate);
    const { scores, min, max } = normaliseFused(
      ordered.map((c) => c.fusion.final),
      { onWarning: warn },
    );

    const chunks = ordered.map((c, i): RetrievedChunk => {
      const pack: ChunkProvenance["pack"] =
        c.pack.decision === "packed"
          ? {
              decision: "packed",
              tokens: c.tokens,
              order: c.pack.order,
              runningTotal: c.pack.runningTotal,
            }
          : {
              decision: "dropped",
              tokens: c.tokens,
              reason: c.pack.reason,
              ...(c.pack.remoteReason !== "" ? { remoteReason: c.pack.remoteReason } : {}),
            };
      return {
        id: c.id,
        text: c.text,
        score: scores[i]!,
        rawScore: c.fusion.final,
        rawMetric: "rank_fusion",
        rank: i + 1,
        source: c.path,
        metadata: {
          path: c.path,
          headingPath: c.headingPath,
          tags: c.tags,
          hash: c.hash,
          tokens: c.tokens,
        },
        rejected: c.pack.decision === "dropped",
        provenance: {
          hits: c.hits,
          fusion: {
            method: "rrf",
            base: c.fusion.base,
            boosts: c.fusion.boosts,
            final: c.fusion.final,
            rank: i + 1,
          },
          pack,
        },
      };
    });

    const packed = chunks
      .filter((c) => !c.rejected)
      .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);
    const used = packed.at(-1)?.provenance!.pack.runningTotal ?? 0;
    const conformance = repackConformance(chunks, result.budgetTokens, health.pack);
    if (conformance.repack === "approximate") {
      warn(`Budget preview is approximate: ${conformance.detail}`);
    }

    const info: RetrievalPipelineInfo = {
      profile: profile.id,
      apiVersion: result.apiVersion,
      indexVersion: result.indexVersion,
      queryEmbedding: "remote",
      ...(health.embeddingModel !== undefined ? { embeddingModel: health.embeddingModel } : {}),
      stages: health.stages.map((stage) => ({
        ...stage,
        returned: result.stageCounts[stage.id] ?? 0,
      })),
      fusion: health.fusion,
      selection: "budget",
      budget: {
        unit: "tokens",
        requested: result.budgetTokens,
        used,
        min: health.budget.min,
        max: health.budget.max,
        ...(health.tokeniser !== undefined ? { tokeniser: health.tokeniser } : {}),
      },
      pack: health.pack,
      repack: conformance.repack,
      score: { kind: "rank_fusion", normalisation: "min_max", min, max },
    };
    context?.reportPipeline?.(info);

    return options.includeRejected ? chunks : chunks.filter((c) => !c.rejected);
  }

  /** Checks that leave the payload correct; each adds one warning (ARCHITECTURE §18.3). */
  private crossCheck(
    connection: Connection,
    query: string,
    budgetTokens: number | undefined,
    result: RemotePipelineResult,
    warn: (message: string) => void,
  ) {
    if (result.query !== query) {
      warn("The pipeline echoed a different query from the one sent");
    }
    if (budgetTokens !== undefined && result.budgetTokens !== budgetTokens) {
      warn(
        `The pipeline used a budget of ${result.budgetTokens} tokens, not the ${budgetTokens} requested`,
      );
    }
    const finals = result.candidates.map((c) => c.fusion.final);
    if (finals.some((value, i) => i > 0 && value > finals[i - 1]!)) {
      warn("The pipeline's fused[] was not sorted by final score; the inspector sorted it");
    }
    const off = result.candidates.filter(
      (c) =>
        Math.abs(
          c.fusion.base + c.fusion.boosts.reduce((sum, b) => sum + b.value, 0) - c.fusion.final,
        ) > FUSION_TOLERANCE,
    );
    if (off.length > 0) {
      warn(
        `For ${off.length} candidate${off.length === 1 ? "" : "s"}, final is not rrf + link_boost (${off
          .slice(0, 3)
          .map((c) => c.id)
          .join(", ")})`,
      );
    }
    const lastTotal =
      result.candidates
        .flatMap((c) => (c.pack.decision === "packed" ? [c.pack] : []))
        .sort((a, b) => a.order - b.order)
        .at(-1)?.runningTotal ?? 0;
    if (result.tokensUsed !== lastTotal || result.tokensUsed > result.budgetTokens) {
      warn(
        `The pipeline reported tokens_used ${result.tokensUsed}, but its packed chunks run to ${lastTotal} tokens against a budget of ${result.budgetTokens}`,
      );
    }
    if (result.indexVersion !== connection.indexVersion) {
      warn(
        `The remote index changed since connect (${connection.indexVersion} → ${result.indexVersion}); compare and history entries from before refer to the old index`,
      );
      connection.indexVersion = result.indexVersion;
    }
  }

  private checkVersion(
    connection: Pick<Connection, "options" | "profile">,
    phase: Phase,
    json: unknown,
  ) {
    const reported = connection.profile.apiVersionOf(json);
    const pinned = connection.options.apiVersion;
    if (reported !== undefined && majorOf(reported) !== pinned) {
      throw this.error(
        phase === "connect" ? "ADAPTER_CONNECT_FAILED" : "RETRIEVAL_FAILED",
        `The inspection API reports version ${reported}; this adapter is pinned to major ${pinned}`,
        `Set apiVersion to "${majorOf(reported)}" only if profile ${connection.profile.id} supports it, or use a matching version of the inspection API`,
      );
    }
  }

  private parse<T>(phase: Phase, run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof RemoteProtocolError) {
        throw this.error(
          phase === "connect" ? "ADAPTER_CONNECT_FAILED" : "RETRIEVAL_FAILED",
          error.message,
          error.hint,
        );
      }
      throw error;
    }
  }

  /** One request, no retry; every failure leaves as an AdapterError (ARCHITECTURE §18.13). */
  private async call(
    connection: Pick<Connection, "options" | "profile" | "guard">,
    phase: Phase,
    request: { path: string; body?: unknown; signal?: AbortSignal; traceId?: string },
  ): Promise<unknown> {
    const failed: ErrorCode = phase === "connect" ? "ADAPTER_CONNECT_FAILED" : "RETRIEVAL_FAILED";
    const { options, profile, guard } = connection;
    const newer = `The API may be newer than profile ${profile.id}; check apiVersion and the inspection API version`;
    let response: GuardedResponse;
    try {
      response = await guard.request({
        method: request.body === undefined ? "GET" : "POST",
        path: request.path,
        ...(request.body !== undefined ? { body: request.body } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.traceId !== undefined ? { traceId: request.traceId } : {}),
      });
      if (!response.ok) throw await this.httpError(response, failed, options, profile);
      return await response.json();
    } catch (error) {
      if (error instanceof AdapterError) throw error;
      if (!(error instanceof GuardedFetchError)) {
        throw this.error(failed, `The request to ${guard.host} failed`, undefined, error);
      }
      switch (error.rule) {
        case "timeout":
          throw this.error(
            "UPSTREAM_TIMEOUT",
            error.message,
            `Raise timeoutMs (now ${options.timeoutMs} ms, at most timeouts.searchMs) or check the remote pipeline's load`,
          );
        case "network":
          throw this.error(
            failed,
            error.message,
            "Is Tailscale connected on this machine? (`tailscale status`)",
          );
        case "tls":
          throw this.error(
            failed,
            error.message,
            "Serve the API with a certificate for this name (`tailscale cert`)",
          );
        case "redirect":
          throw this.error(
            failed,
            error.message,
            "Redirects are refused; set `url` to the final address",
          );
        case "body_cap":
          throw this.error(
            failed,
            error.message,
            `Raise maxResponseBytes (now ${options.maxResponseBytes}) if the pipeline returns more candidates`,
          );
        case "content_type":
        case "not_json":
          throw this.error(failed, error.message, newer);
        default:
          throw this.error(failed, error.message);
      }
    }
  }

  private async httpError(
    response: GuardedResponse,
    failed: ErrorCode,
    options: RemotePipelineOptions,
    profile: RemotePipelineProfile,
  ): Promise<AdapterError> {
    const { status } = response;
    if (status === 401 || status === 403) {
      return this.error(
        failed,
        `The inspection API answered ${status}`,
        `The inspection API rejected the token in ${options.tokenEnv}`,
      );
    }
    if (status === 404) {
      return this.error(
        failed,
        "The inspection API answered 404",
        "No inspection API v" + profile.apiMajor + " at this URL; check `url` and `apiVersion`",
      );
    }
    if (status === 429) {
      const retryAfter = response.headers.get("retry-after");
      return this.error(
        "RATE_LIMITED",
        "The inspection API is rate limiting requests",
        retryAfter ? `Retry after ${retryAfter} s (Retry-After: ${retryAfter})` : "Retry later",
      );
    }
    let snippet = "";
    try {
      snippet = (await response.text()).replace(/\s+/g, " ").trim();
    } catch {
      // The status alone is enough.
    }
    snippet = this.scrub(snippet).slice(0, SNIPPET_CHARS);
    return this.error(
      failed,
      `The inspection API answered ${status}${snippet ? `: ${snippet}` : ""}`,
    );
  }

  /**
   * A remote error body is the remote side's text; the token is masked in it the way the server's
   * scrubber masks every secret (first 3 + … + last 4), so it never travels onward.
   */
  private scrub(text: string): string {
    const { token } = this.deps;
    return token ? text.split(token).join(`${token.slice(0, 3)}…${token.slice(-4)}`) : text;
  }
}
