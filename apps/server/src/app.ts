import type { AdapterRegistry, ClaudeClient, EmbeddingCache } from "@rpi/core";
import { runInspection } from "@rpi/core";
import {
  AppError,
  QUERY_DEFAULTS,
  QueryRequestSchema,
  ValidationError,
  resolveQueryRequest,
} from "@rpi/shared";
import type { ErrorCode, InspectionStreamEvent } from "@rpi/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Config } from "./config";
import { redactOptions } from "./redact";
import { hostAllowlist } from "./security";

const MAX_BODY_BYTES = 1024 * 1024;

const TokenCountRequestSchema = z.object({
  system: z.string(),
  user: z.string().min(1),
  model: z.string().min(1).optional(),
});

const issuesOf = (error: z.ZodError) => ({
  issues: error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
});

const jsonBody = (c: Context<Env>) =>
  c.req.json().catch((cause: unknown) => {
    throw new ValidationError("Request body must be valid JSON", { cause });
  });

export interface AppDeps {
  config: Config;
  registry: AdapterRegistry;
  claude: ClaudeClient;
  cache?: EmbeddingCache;
  log?: (entry: Record<string, unknown>) => void;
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

export function createApp({ config, registry, claude, cache, log = () => {} }: AppDeps) {
  const app = new Hono<Env>();

  app.use(requestId());
  // Before CORS and routes: a page on a rebound domain gets nothing back, not even preflight headers.
  app.use(hostAllowlist(config));
  app.use(cors({ origin: (origin) => (config.corsOrigins.includes(origin) ? origin : null) }));
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    log({
      requestId: c.get("requestId"),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Math.round(performance.now() - start),
    });
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        errorBody(c, err.code, err.message, { hint: err.hint, details: err.details }),
        err.httpStatus as ContentfulStatusCode,
      );
    }
    log({ requestId: c.get("requestId"), level: "error", error: err.message, stack: err.stack });
    return c.json(errorBody(c, "INTERNAL_ERROR", "Internal server error"), 500);
  });

  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) =>
      c.json(errorBody(c as Context<Env>, "VALIDATION_ERROR", "Request body exceeds 1 MB"), 413),
  });

  app.on("POST", "*", limitBody);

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
    }),
  );

  const optionsById = new Map(config.adapters.map((a) => [a.id, redactOptions(a.options)]));
  const adapterSummaries = () =>
    registry.list().map((a) => ({ ...a, options: optionsById.get(a.id) ?? {} }));

  app.get("/adapters", (c) =>
    c.json({ adapters: adapterSummaries(), ...(cache ? { embeddingCache: cache.stats() } : {}) }),
  );

  app.post("/adapters/:id/connect", async (c) => {
    const id = c.req.param("id");
    await registry.reconnect(id);
    return c.json({ adapter: adapterSummaries().find((a) => a.id === id) });
  });

  app.get("/config/defaults", (c) =>
    c.json({
      ...QUERY_DEFAULTS,
      model: config.model,
      maxTokens: config.maxTokens,
      generationEnabled: claude.configured,
    }),
  );

  const parseQuery = async (c: Context<Env>) => {
    const parsed = QueryRequestSchema.safeParse(await jsonBody(c));
    if (!parsed.success) {
      throw new ValidationError("Invalid query request", { details: issuesOf(parsed.error) });
    }
    const resolved = resolveQueryRequest(parsed.data, {
      model: config.model,
      maxTokens: config.maxTokens,
    });
    return { query: parsed.data.query, ...resolved };
  };
  const pipelineDeps = {
    getAdapter: (id: string) => registry.get(id),
    claude,
    attribution: { model: config.attributionModel, timeoutMs: config.timeouts.attributionMs },
  };

  app.post("/query", async (c) => {
    const request = await parseQuery(c);
    return c.json(await runInspection(pipelineDeps, request, c.req.raw.signal));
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
          await stream.writeSSE({ event: event.event, data: JSON.stringify(event.data) });
        });
        return writes;
      };
      try {
        const payload = await runInspection(pipelineDeps, request, signal, (e) => void send(e));
        await send({ event: "done", data: { payload } });
      } catch (err) {
        if (signal.aborted) return;
        if (!(err instanceof AppError)) {
          log({ requestId: c.get("requestId"), level: "error", error: (err as Error).message });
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
    const inputTokens = await claude.countTokens({
      system: parsed.data.system,
      user: parsed.data.user,
      model,
      signal: c.req.raw.signal,
    });
    return c.json({ inputTokens, model });
  });

  return app;
}
