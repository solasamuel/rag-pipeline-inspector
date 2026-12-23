export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "ADAPTER_NOT_FOUND",
  "ADAPTER_CONNECT_FAILED",
  "RETRIEVAL_FAILED",
  "EMBEDDING_FAILED",
  "EMBEDDING_DIMENSION_MISMATCH",
  "PROMPT_BUILD_FAILED",
  "GENERATION_FAILED",
  "UPSTREAM_TIMEOUT",
  "RATE_LIMITED",
  "HOST_NOT_ALLOWED",
  "ORIGIN_NOT_ALLOWED",
  "LOCAL_ONLY_VIOLATION",
  "NOT_FOUND",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  ADAPTER_NOT_FOUND: 404,
  ADAPTER_CONNECT_FAILED: 502,
  RETRIEVAL_FAILED: 502,
  EMBEDDING_FAILED: 502,
  EMBEDDING_DIMENSION_MISMATCH: 422,
  PROMPT_BUILD_FAILED: 500,
  GENERATION_FAILED: 502,
  UPSTREAM_TIMEOUT: 504,
  RATE_LIMITED: 429,
  HOST_NOT_ALLOWED: 403,
  ORIGIN_NOT_ALLOWED: 403,
  LOCAL_ONLY_VIOLATION: 403,
  NOT_FOUND: 404,
  INTERNAL_ERROR: 500,
};

export const httpStatusFor = (code: ErrorCode): number => HTTP_STATUS[code];

export interface AppErrorOptions {
  /** Actionable remediation shown to the user. */
  hint?: string;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  override name = "AppError";
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.code = code;
    this.httpStatus = httpStatusFor(code);
    this.hint = options.hint;
    this.details = options.details;
  }
}

export class AdapterError extends AppError {
  override name = "AdapterError";
  readonly adapterKind: string | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: AppErrorOptions & { adapterKind?: string } = {},
  ) {
    super(code, message, options);
    this.adapterKind = options.adapterKind;
  }
}

export class EmbeddingError extends AppError {
  override name = "EmbeddingError";
}

export class GenerationError extends AppError {
  override name = "GenerationError";
}

export class ValidationError extends AppError {
  override name = "ValidationError";

  constructor(message: string, options: AppErrorOptions = {}) {
    super("VALIDATION_ERROR", message, options);
  }
}
