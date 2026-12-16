export type DbErrorCode =
  | "not_found"
  | "conflict"
  | "invalid"
  | "invalid_profit_shares"
  | "already_reversed";

/**
 * Domain error thrown by query functions for expected failures (bad input, missing rows,
 * business-rule violations). Server actions can show `message` to the user and switch on `code`.
 */
export class DbError extends Error {
  readonly code: DbErrorCode;
  /** Name of the offending input field, when the failure is about one (e.g. `gstin`). */
  readonly field?: string;
  constructor(code: DbErrorCode, message: string, field?: string) {
    super(message);
    this.name = "DbError";
    this.code = code;
    if (field !== undefined) this.field = field;
  }
}

/** Walks the `cause` chain (Drizzle wraps driver errors) looking for a message match. */
export function errorChainMessage(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 6; depth++) {
    parts.push(cur instanceof Error ? cur.message : String(cur));
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  return parts.join(" | ");
}

/** True for SQLite UNIQUE / PRIMARY KEY violations, however deeply wrapped. */
export function isUniqueViolation(err: unknown): boolean {
  return /UNIQUE constraint failed/i.test(errorChainMessage(err));
}
