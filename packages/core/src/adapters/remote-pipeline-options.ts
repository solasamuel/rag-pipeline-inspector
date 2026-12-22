import { z } from "zod";
import { EndpointError, checkEndpointUrl } from "../net/endpoint";
import { EXTRA_HEADER_NAME } from "../net/guarded-fetch";

/** Profiles this build can speak; each is one file and a registry entry (ARCHITECTURE §18.3). */
export const REMOTE_PIPELINE_PROFILES = ["jalingo-v1"] as const;
export type RemotePipelineProfileId = (typeof REMOTE_PIPELINE_PROFILES)[number];

export const REMOTE_GENERATION_RULES = ["private", "skip", "any"] as const;
export type RemoteGenerationRule = (typeof REMOTE_GENERATION_RULES)[number];

export const MIN_RESPONSE_BYTES = 64 * 1024;
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_RESPONSE_BYTES = 2 * 1024 * 1024;
/** The scrubber masks values of 8 characters or more; a credential must always be maskable. */
export const MIN_CREDENTIAL_LENGTH = 16;

/** Keys that would put a credential in the config file, which is refused (D-21). */
const CREDENTIAL_KEY =
  /^(token|key|apikey|api_key|secret|password|bearer|authorization|headers?)$/i;

export interface RemotePipelineOptionsContext {
  /** timeouts.searchMs: the default and the ceiling of timeoutMs. */
  searchTimeoutMs: number;
  insecureHttpHosts?: readonly string[];
}

/** Options of a `remote-pipeline` adapter, checked at startup (ARCHITECTURE §18.2). */
export function remotePipelineOptionsSchema({
  searchTimeoutMs,
  insecureHttpHosts = [],
}: RemotePipelineOptionsContext) {
  const shape = z.strictObject({
    url: z.string().superRefine((url, ctx) => {
      try {
        checkEndpointUrl(url, { insecureHttpHosts });
      } catch (error) {
        if (!(error instanceof EndpointError)) throw error;
        ctx.addIssue({ code: "custom", message: error.message });
      }
    }),
    profile: z.enum(REMOTE_PIPELINE_PROFILES),
    tokenEnv: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be the name of an environment variable"),
    apiVersion: z.string().regex(/^\d+$/, 'must be a major version such as "1"').default("1"),
    timeoutMs: z
      .number()
      .int()
      .positive()
      .max(searchTimeoutMs, `must not exceed timeouts.searchMs (${searchTimeoutMs})`)
      .default(searchTimeoutMs),
    maxResponseBytes: z
      .number()
      .int()
      .min(
        MIN_RESPONSE_BYTES,
        `must be between ${MIN_RESPONSE_BYTES} and ${MAX_RESPONSE_BYTES} bytes`,
      )
      .max(
        MAX_RESPONSE_BYTES,
        `must be between ${MIN_RESPONSE_BYTES} and ${MAX_RESPONSE_BYTES} bytes`,
      )
      .default(DEFAULT_RESPONSE_BYTES),
    generation: z.enum(REMOTE_GENERATION_RULES).default("private"),
    traceHeader: z
      .string()
      .regex(EXTRA_HEADER_NAME, "must be a header name matching x-[a-z0-9-]{1,48}")
      .optional(),
  });
  // Credentials are checked first so that the message says where a token belongs, and never
  // echoes it: the key is named, the value is not.
  return z
    .record(z.string(), z.unknown())
    .superRefine((options, ctx) => {
      for (const key of Object.keys(options)) {
        if (CREDENTIAL_KEY.test(key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message:
              "credentials are not accepted in the config file: put the token in an environment variable and name that variable in tokenEnv",
          });
        }
      }
    })
    .pipe(shape);
}

export type RemotePipelineOptions = z.output<ReturnType<typeof remotePipelineOptionsSchema>>;
