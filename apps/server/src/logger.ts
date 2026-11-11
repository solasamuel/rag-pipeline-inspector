import { pino } from "pino";
import type { Logger } from "pino";
import { createScrubber } from "./redact";

export type { Logger };

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LoggerOptions {
  level: LogLevel;
  /** Allow `stage_content` entries (query, chunks, prompt, response). Only emitted at debug. */
  content?: boolean;
  /** Secret values masked in every line, wherever they appear. */
  secrets?: readonly string[];
  destination?: { write(line: string): void };
}

/** Field paths whose values are always censored, whatever their content. */
const REDACT_PATHS = [
  "apiKey",
  "key",
  "authorization",
  "*.apiKey",
  "*.key",
  "*.authorization",
  "*.password",
  "*.connectionString",
  "headers.authorization",
  'headers["x-api-key"]',
  "headers.apikey",
];

/** Structured JSON logs (ARCHITECTURE §12.4): content-free at info, secrets never written. */
export function createLogger({
  level,
  content = false,
  secrets = [],
  destination,
}: LoggerOptions): Logger {
  const scrub = createScrubber(secrets);
  return pino(
    {
      level,
      base: undefined,
      redact: { paths: REDACT_PATHS, censor: "[redacted]" },
      hooks: {
        // Content entries are dropped unless explicitly allowed, whatever level is set.
        logMethod(args, method) {
          const first = args[0] as { event?: unknown } | undefined;
          if (!content && first && typeof first === "object" && first.event === "stage_content")
            return;
          method.apply(this, args);
        },
        streamWrite: scrub,
      },
    },
    destination ?? pino.destination(1),
  );
}

/** A logger that writes nothing, for tests and embedding. */
export const silentLogger = (): Logger => pino({ level: "silent" });
