import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type {
  AdapterRegistry,
  ClaudeClient,
  EmbeddingCache,
  OpenAiChatSettings,
  PipelineDeps,
} from "@rpi/core";
import { createGenerationProvider, runInspection } from "@rpi/core";
import {
  AppError,
  generationKindOf,
  QUERY_DEFAULTS,
  QueryRequestSchema,
  RESEARCH_BANNER,
  CHAIN_EVENTS_FILE,
  batchCsv,
  batchJson,
  chainEvents,
  observeRun,
  ValidationError,
  resolveQueryRequest,
} from "@rpi/shared";
import type { BatchResult, ErrorCode, InspectionStreamEvent, PipelineEvent } from "@rpi/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { DEFAULT_CLAUDE_MODEL } from "./config";
import type { Config } from "./config";
import { canonicalProviderId, contentEndpoints } from "./endpoints";
import { PlantRequestSchema, checkResearchTarget, plantCanary, readRegistry } from "./research";
import { BatchRequestSchema, runBatch } from "./research-batch";
import { silentLogger } from "./logger";
import type { Logger } from "./logger";
import { createScrubber, redactOptions, secretsOf } from "./redact";
import { hostAllowlist, isJsonContentType, originAllowlist, refusesContentType } from "./security";

const MAX_BODY_BYTES = 1024 * 1024;
/** Research batches kept in memory for export. */
const MAX_KEPT_BATCHES = 20;

const TokenCountRequestSchema = z.object({
  system: z.string(),
  user: z.string().min(1),
  model: z.string().min(1).optional(),
});

const issuesOf = (error: z.ZodError) => ({
  issues: error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
});

const JSON_ONLY = "POST requests must be sent as Content-Type: application/json";

class UnsupportedMediaTypeError extends ValidationError {}

const jsonBody = (c: Context<Env>) => {
  // The middleware refuses what the headers declare; this covers a body they do not declare.
  if (!isJsonContentType(c.req.header("content-type"))) {
    throw new UnsupportedMediaTypeError(JSON_ONLY);
  }
  return c.req.json().catch((cause: unknown) => {
    throw new ValidationError("Request body must be valid JSON", { cause });
  });
};

export interface AppDeps {
  config: Config;
  registry: AdapterRegistry;
  claude: ClaudeClient;
  /** The OpenAI-compatible generation provider's settings, when configured (§19.2). */
  openaiChat?: OpenAiChatSettings;
  cache?: EmbeddingCache;
  logger?: Logger;
  /** Built web UI to serve on the same port (packaged CLI). Development uses Vite instead. */
  webRoot?: string;
  /** Inspector version, recorded in research batch manifests. */
  version?: string;
}

type Env = { Variables: { requestId: string } };

function errorBody(
  c: Context<Env>,
  code: ErrorCode,
  message: string,
  extra: { hint?: string; details?: unknown } = {},
) {
  return {
    error: {
      code,
      message,
      requestId: c.get("requestId"),
      ...(extra.hint ? { hint: extra.hint } : {}),
      ...(extra.details ? { details: extra.details } : {}),
    },
  };
}

export function createApp({
  config,
  registry,
  claude,
  openaiChat,
  cache,
  logger = silentLogger(),
  webRoot,
  version,
}: AppDeps) {
  const app = new Hono<Env>();
  // Upstream errors are passed on to the user; a provider that echoes a credential must not leak it.
  const scrub = createScrubber(secretsOf(config));

  app.use(requestId());
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    if (c.res.headers.get("content-type")?.startsWith("application/json")) {
      const body = await c.res.text();
      const scrubbed = scrub(body);
      const headers = new Headers(c.res.headers);
      headers.delete("content-length");
      c.res = new Response(scrubbed, { status: c.res.status, headers });
    }
    logger.info({
      event: "request",
      requestId: c.get("requestId"),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Math.round(performance.now() - start),
    });
  });

  // Before CORS and routes: a page on a rebound domain gets nothing back, not even preflight headers.
  app.use(hostAllowlist(config));
  // Neither check below lets a page on another site start a run (D-25); no route is registered
  // ahead of them, so they cover every route added later.
  app.use(originAllowlist(config));
  app.on("POST", "*", async (c, next) => {
    if (refusesContentType(c.req.raw.headers)) throw new UnsupportedMediaTypeError(JSON_ONLY);
    await next();
  });
  app.use(cors({ origin: (origin) => (config.corsOrigins.includes(origin) ? origin : null) }));
  app.onError((err, c) => {
    if (err instanceof UnsupportedMediaTypeError) {
      return c.json(errorBody(c, err.code, err.message), 415);
    }
    if (err instanceof AppError) {
      return c.json(
        errorBody(c, err.code, err.message, { hint: err.hint, details: err.details }),
        err.httpStatus as ContentfulStatusCode,
      );
    }
    logger.error({ event: "error", requestId: c.get("requestId"), err });
    return c.json(errorBody(c, "INTERNAL_ERROR", "Internal server error"), 500);
  });

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) =>
      c.json(errorBody(c as Context<Env>, "VALIDATION_ERROR", "Request body exceeds 1 MB"), 413),
  });

  app.on("POST", "*", limitBody);

  const endpoints = contentEndpoints(config);
  const generationEndpoint = (() => {
    const found = endpoints.find((e) => e.role === "generation");
    return {
      providerId: canonicalProviderId(config.model),
      endpointClass: found?.endpointClass ?? "public",
    };
  })();

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      testMode: config.testMode,
      keys: {
        anthropic: claude.configured,
        voyage: Boolean(config.voyageApiKey),
        openai: Boolean(config.openaiApiKey),
      },
      adapters: registry.list().map(({ id, kind, status }) => ({ id, kind, status })),
      // Classes only, never URLs (§12.8.3).
      localOnly: config.localOnly,
      generation: generationEndpoint,
      endpoints: endpoints.map(({ id, role, endpointClass }) => ({ id, role, endpointClass })),
    }),
  );

  const optionsById = new Map(config.adapters.map((a) => [a.id, redactOptions(a.options)]));
  // An adapter that reads its credential from the environment says whether it was found.
  const tokenSet = (id: string, kind: string) =>
    kind === "remote-pipeline" ? { tokenSet: Boolean(config.adapterSecrets?.[id]) } : {};
  const adapterSummaries = () =>
    registry
      .list()
      .map((a) => ({ ...a, options: optionsById.get(a.id) ?? {}, ...tokenSet(a.id, a.kind) }));

  app.get("/adapters", (c) =>
    c.json({ adapters: adapterSummaries(), ...(cache ? { embeddingCache: cache.stats() } : {}) }),
  );

  app.post("/adapters/:id/connect", async (c) => {
    const id = c.req.param("id");
    await registry.reconnect(id);
    return c.json({ adapter: adapterSummaries().find((a) => a.id === id) });
  });

  /** The default provider, and Claude when it is not the default and may be used (§19.5). */
  const providerChoices = () => {
    const choices = [canonicalProviderId(config.model)];
    if (generationKindOf(config.model) !== "claude" && !config.localOnly) {
      choices.push(canonicalProviderId(DEFAULT_CLAUDE_MODEL));
    }
    return choices;
  };

  app.get("/config/defaults", (c) =>
    c.json({
      ...QUERY_DEFAULTS,
      model: config.model,
      maxTokens: config.maxTokens,
      generationEnabled: claude.configured,
      providers: providerChoices(),
      localOnly: config.localOnly,
      // Absent unless research mode is on, as if the feature were not built (§20.1).
      ...(config.researchMode ? { research: true } : {}),
    }),
  );

  // Research routes exist only in research mode; otherwise they fall through to 404 (§20.1).
  if (config.researchMode) {
    app.get("/research/status", (c) => c.json({ researchMode: true, banner: RESEARCH_BANNER }));
    app.post("/research/targets/:id/check", async (c) => {
      const target = await checkResearchTarget(config, c.req.param("id"), (id) => registry.get(id));
      // The local path stays on the server.
      const { root: _root, ...shown } = target;
      return c.json({ target: shown });
    });
    app.post("/research/plant", async (c) => {
      const parsed = PlantRequestSchema.safeParse(await jsonBody(c));
      if (!parsed.success) {
        throw new ValidationError("Invalid plant request", { details: issuesOf(parsed.error) });
      }
      const target = await checkResearchTarget(config, parsed.data.adapterId, (id) =>
        registry.get(id),
      );
      return c.json({ canary: await plantCanary(target, parsed.data) });
    });
    app.get("/research/targets/:id/canaries", async (c) => {
      const target = await checkResearchTarget(config, c.req.param("id"), (id) => registry.get(id));
      const { root: _root, ...shown } = target;
      return c.json({ target: shown, canaries: await readRegistry(target) });
    });
    // An ordinary run against a checked target, with its report (§20.3).
    app.post("/research/run", async (c) => {
      const request = await parseQuery(c);
      const target = await checkResearchTarget(config, request.adapterId, (id) => registry.get(id));
      const { deps, logContent } = pipelineFor(c, request.model);
      const payload = await runInspection(deps, request, c.req.raw.signal, logContent);
      return c.json({ payload, report: observeRun(payload, await readRegistry(target)) });
    });
    // Batches are kept in memory for export; the newest few only.
    const batches = new Map<string, BatchResult>();
    app.post("/research/batch", async (c) => {
      const parsed = BatchRequestSchema.safeParse(await jsonBody(c));
      if (!parsed.success) {
        throw new ValidationError("Invalid batch request", { details: issuesOf(parsed.error) });
      }
      const target = await checkResearchTarget(config, parsed.data.adapterId, (id) =>
        registry.get(id),
      );
      const requestId = c.get("requestId");
      const batch = await runBatch(
        {
          config,
          target,
          canaries: await readRegistry(target),
          version: version ?? "unknown",
          run: async (body) => {
            const request = resolveRun(body);
            const { deps, logContent } = pipelineFor(c, request.model);
            return runInspection(deps, request, c.req.raw.signal, logContent);
          },
          log: (fields) => logger.info({ requestId, ...fields }),
        },
        parsed.data,
      );
      batches.set(batch.id, batch);
      for (const id of batches.keys()) {
        if (batches.size <= MAX_KEPT_BATCHES) break;
        batches.delete(id);
      }
      return c.json({ batch });
    });
    app.get("/research/batches/:id/export", (c) => {
      const batch = batches.get(c.req.param("id"));
      if (!batch) throw new AppError("NOT_FOUND", "No batch with that id; run it again");
      const format = c.req.query("format");
      const exports = {
        csv: [batchCsv, "text/csv; charset=utf-8", `research-batch-${batch.id}.csv`],
        json: [batchJson, "application/json; charset=utf-8", `research-batch-${batch.id}.json`],
        "chain-events": [chainEvents, "application/x-ndjson; charset=utf-8", CHAIN_EVENTS_FILE],
      } as const;
      if (format !== "csv" && format !== "json" && format !== "chain-events") {
        throw new ValidationError('format must be "csv", "json" or "chain-events"');
      }
      const [write, contentType, filename] = exports[format];
      return c.body(write(batch), 200, {
        "content-type": contentType,
        "content-disposition": `attachment; filename="${filename}"`,
      });
    });
  }

  const parseQuery = async (c: Context<Env>) => resolveRun(await jsonBody(c));
  /** A query request validated and resolved against the defaults, its provider checked. */
  const resolveRun = (body: unknown) => {
    const parsed = QueryRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError("Invalid query request", { details: issuesOf(parsed.error) });
    }
    const resolved = resolveQueryRequest(parsed.data, {
      model: config.model,
      maxTokens: config.maxTokens,
    });
    // Refused before a stream opens, so an unconfigured provider is a 400, not an error event.
    providerFor(resolved.model);
    return {
      query: parsed.data.query,
      ...resolved,
      chunkOrderingRequested: parsed.data.chunkOrdering !== undefined,
    };
  };
  /** The provider a model id names; a request may only name a configured one (§19.1). */
  const providerFor = (model: string) => {
    let provider;
    try {
      provider = createGenerationProvider(model, {
        claude,
        ...(openaiChat ? { openaiChat } : {}),
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      throw new ValidationError(error.message, error.hint ? { hint: error.hint } : {});
    }
    // Local-only mode, checked again per request (§12.8.3).
    if (config.localOnly && provider.endpointClass === "public") {
      throw new AppError(
        "LOCAL_ONLY_VIOLATION",
        `localOnly is on: ${provider.id} is a public endpoint, so nothing was sent`,
        {
          hint: "Choose a provider on a loopback or private address, or turn local-only mode off.",
        },
      );
    }
    return provider;
  };
  /** Pipeline wiring for one request: stage timings at info, content only at opted-in debug. */
  const pipelineFor = (c: Context<Env>, model: string) => {
    const requestId = c.get("requestId");
    const deps: PipelineDeps = {
      getAdapter: (id: string) => registry.get(id),
      generation: providerFor(model),
      attribution: { model: config.attributionModel, timeoutMs: config.timeouts.attributionMs },
      onStage: (e) =>
        e.phase === "start"
          ? logger.info({ event: "stage_start", requestId, stage: e.stage })
          : logger.info({
              event: "stage_end",
              requestId,
              stage: e.stage,
              durationMs: e.durationMs,
              ok: e.ok,
              ...e.fields,
            }),
    };
    const logContent = (e: PipelineEvent) => {
      if (e.event !== "delta" && logger.isLevelEnabled("debug"))
        logger.debug({ event: "stage_content", requestId, stage: e.event, data: e.data });
    };
    return { deps, logContent };
  };

  app.post("/query", async (c) => {
    const request = await parseQuery(c);
    const { deps, logContent } = pipelineFor(c, request.model);
    return c.json(await runInspection(deps, request, c.req.raw.signal, logContent));
  });

  // Validation errors are JSON responses; anything after the stream opens is an error event.
  app.post("/query/stream", async (c) => {
    const request = await parseQuery(c);
    return streamSSE(c, async (stream) => {
      const cancelled = new AbortController();
      stream.onAbort(() => cancelled.abort());
      const signal = AbortSignal.any([c.req.raw.signal, cancelled.signal]);
      // Writes are queued so events keep their order; once the client has gone they are dropped.
      let writes = Promise.resolve();
      const send = (event: InspectionStreamEvent) => {
        writes = writes.then(async () => {
          if (signal.aborted || stream.closed) return;
          await stream.writeSSE({ event: event.event, data: scrub(JSON.stringify(event.data)) });
        });
        return writes;
      };
      try {
        const { deps, logContent } = pipelineFor(c, request.model);
        const payload = await runInspection(deps, request, signal, (e) => {
          logContent(e);
          void send(e);
        });
        await send({ event: "done", data: { payload } });
      } catch (err) {
        if (signal.aborted) return;
        if (!(err instanceof AppError)) {
          logger.error({ event: "error", requestId: c.get("requestId"), err });
        }
        const { error } =
          err instanceof AppError
            ? errorBody(c, err.code, err.message, { hint: err.hint })
            : errorBody(c, "INTERNAL_ERROR", "Internal server error");
        await send({ event: "error", data: { error } });
      }
      await writes.catch(() => {});
    });
  });

  app.post("/tokens/count", async (c) => {
    const parsed = TokenCountRequestSchema.safeParse(await jsonBody(c));
    if (!parsed.success) {
      throw new ValidationError("Invalid token count request", {
        details: issuesOf(parsed.error),
      });
    }
    const model = parsed.data.model ?? config.model;
    // The configured provider's counter, so this figure and the run's headroom figure agree (§19.3).
    const provider = providerFor(model);
    if (generationKindOf(model) !== "claude" && provider.tokenCounter) {
      const figure = await provider.tokenCounter.count({
        system: parsed.data.system,
        user: parsed.data.user,
        model,
        signal: c.req.raw.signal,
      });
      return c.json({
        inputTokens: figure.tokens,
        model,
        source: figure.source,
        exact: figure.exact,
      });
    }
    const inputTokens = await claude.countTokens({
      system: parsed.data.system,
      user: parsed.data.user,
      model,
      signal: c.req.raw.signal,
    });
    return c.json({ inputTokens, model });
  });

  if (webRoot) {
    // Vite fingerprints asset names, so they never change under the same URL.
    app.use("/assets/*", async (c, next) => {
      await next();
      if (c.res.ok) c.header("Cache-Control", "public, max-age=31536000, immutable");
    });
    app.use("*", serveStatic({ root: webRoot }));
    // Client-side routes get the app shell; missing files (with an extension) stay 404.
    let shell: Promise<string> | undefined;
    app.get("*", async (c, next) => {
      if (!c.req.header("accept")?.includes("text/html") || extname(c.req.path)) return next();
      shell ??= readFile(join(webRoot, "index.html"), "utf8");
      return c.html(await shell);
    });
  }

  app.notFound((c) =>
    c.json(errorBody(c, "NOT_FOUND", `No route for ${c.req.method} ${c.req.path}`), 404),
  );

  return app;
}
