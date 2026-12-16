/**
 * Maps every error a service can throw to one HTTP-ish result, used by server actions (as
 * form state) and by the JSON API (as status + body). Unknown errors become a generic 500 and
 * are logged, never echoed.
 */
import { LedgerError } from "@aurelia/core";
import { DbError } from "@aurelia/db";
import { ZodError } from "zod";
import { AuthError } from "./auth-core";

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 500 | 503;

export interface ErrorResult {
  status: ErrorStatus;
  error: string;
  fieldErrors?: Record<string, string[]>;
}

/** A validation or business-rule failure raised by our own service code. */
export class ServiceError extends Error {
  readonly status: ErrorStatus;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(status: ErrorStatus, message: string, fieldErrors?: Record<string, string[]>) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
    if (fieldErrors) this.fieldErrors = fieldErrors;
  }
}

/** Shorthand for a 400 with one field error. */
export function fieldError(field: string, message: string): ServiceError {
  return new ServiceError(400, message, { [field]: [message] });
}

export function zodFieldErrors(error: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : "_form";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

const DB_STATUS: Record<DbError["code"], ErrorStatus> = {
  not_found: 404,
  conflict: 409,
  invalid: 400,
  invalid_profit_shares: 400,
  already_reversed: 409,
};

export function toErrorResult(err: unknown): ErrorResult {
  if (err instanceof ServiceError) {
    return {
      status: err.status,
      error: err.message,
      ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
    };
  }
  if (err instanceof AuthError) {
    return { status: err.status === 500 ? 500 : err.status, error: err.message };
  }
  if (err instanceof ZodError) {
    const fieldErrors = zodFieldErrors(err);
    const first = Object.values(fieldErrors)[0]?.[0] ?? "Invalid input";
    return { status: 400, error: first, fieldErrors };
  }
  if (err instanceof DbError) {
    return {
      status: DB_STATUS[err.code],
      error: err.message,
      ...(err.field ? { fieldErrors: { [err.field]: [err.message] } } : {}),
    };
  }
  if (err instanceof LedgerError) {
    return { status: 400, error: err.errors.join("; ") };
  }
  if (err instanceof RangeError) {
    // Core builders and parsers throw RangeError with messages written for people.
    return { status: 400, error: err.message };
  }
  console.error("[ops] unexpected error", err);
  return { status: 500, error: "Something went wrong. Please try again." };
}
