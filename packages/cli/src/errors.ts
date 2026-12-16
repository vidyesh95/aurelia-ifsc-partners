/** Exit codes: 0 ok, 1 API or validation error, 2 config / auth / connectivity error. */
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_CONFIG = 2;

export type FieldErrors = Record<string, string | string[]>;

export interface CliErrorOptions {
  exitCode?: number;
  status?: number;
  fieldErrors?: FieldErrors;
  hint?: string;
}

export class CliError extends Error {
  readonly exitCode: number;
  readonly status: number | undefined;
  readonly fieldErrors: FieldErrors | undefined;
  readonly hint: string | undefined;

  constructor(message: string, options: CliErrorOptions = {}) {
    super(message);
    this.name = new.target.name;
    this.exitCode = options.exitCode ?? EXIT_ERROR;
    this.status = options.status;
    this.fieldErrors = options.fieldErrors;
    this.hint = options.hint;
  }
}

/** Bad user input caught before (or instead of) calling the API. Exit 1. */
export class ValidationError extends CliError {
  constructor(message: string) {
    super(message, { exitCode: EXIT_ERROR });
  }
}

/** Missing / malformed configuration, unreachable server. Exit 2. */
export class ConfigError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, { exitCode: EXIT_CONFIG, ...(hint ? { hint } : {}) });
  }
}

export const AUTH_HINT =
  "Check CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET (Cloudflare Access service token) and that " +
  "the Access policy for the ops app includes a Service Auth rule for this token.";

/** The API answered with a non-2xx status. 401/403 are auth problems (exit 2); the rest exit 1. */
export class ApiError extends CliError {
  constructor(status: number, message: string, fieldErrors?: FieldErrors) {
    const auth = status === 401 || status === 403;
    super(message, {
      exitCode: auth ? EXIT_CONFIG : EXIT_ERROR,
      status,
      ...(fieldErrors ? { fieldErrors } : {}),
      ...(auth ? { hint: AUTH_HINT } : {}),
    });
  }
}

export interface DescribedError {
  exitCode: number;
  /** Human-readable, multi-line text for stderr. */
  text: string;
  /** Machine-readable form for `--json`. */
  json: { error: string; status?: number; fieldErrors?: FieldErrors; hint?: string };
}

function formatFieldErrors(fieldErrors: FieldErrors): string[] {
  return Object.entries(fieldErrors).map(([field, msg]) => {
    const text = Array.isArray(msg) ? msg.join("; ") : msg;
    return `  ${field}: ${text}`;
  });
}

/** Map any thrown value to an exit code and a printable message. */
export function describeError(err: unknown): DescribedError {
  if (err instanceof CliError) {
    const lines = [`Error: ${err.message}${err.status ? ` (HTTP ${err.status})` : ""}`];
    if (err.fieldErrors && Object.keys(err.fieldErrors).length > 0) {
      lines.push(...formatFieldErrors(err.fieldErrors));
    }
    if (err.hint) lines.push(`Hint: ${err.hint}`);
    return {
      exitCode: err.exitCode,
      text: lines.join("\n"),
      json: {
        error: err.message,
        ...(err.status ? { status: err.status } : {}),
        ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
        ...(err.hint ? { hint: err.hint } : {}),
      },
    };
  }
  // Core helpers (parseRupees, parseDate, ...) throw RangeError for bad input.
  if (err instanceof RangeError) {
    return {
      exitCode: EXIT_ERROR,
      text: `Error: ${err.message}`,
      json: { error: err.message },
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { exitCode: EXIT_ERROR, text: `Error: ${message}`, json: { error: message } };
}
