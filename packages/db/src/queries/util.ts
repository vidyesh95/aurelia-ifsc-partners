import { isValidDate, todayIST } from "@aurelia/core";
import { and, gte, lte, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { DbError } from "../errors.ts";

/** Inclusive date range where either side may be open. */
export interface LedgerRange {
  start?: string;
  end?: string;
}

export function assertDate(value: string, label = "date"): string {
  if (!isValidDate(value)) {
    throw new DbError("invalid", `${label} must be a valid YYYY-MM-DD date, got "${value}"`);
  }
  return value;
}

export function assertRange(range: LedgerRange | undefined): void {
  if (range?.start !== undefined) assertDate(range.start, "range.start");
  if (range?.end !== undefined) assertDate(range.end, "range.end");
}

/** `column >= start AND column <= end` (either optional); `undefined` when no bounds. */
export function dateBetween(
  column: AnySQLiteColumn,
  range: LedgerRange | undefined,
): SQL | undefined {
  if (!range) return undefined;
  const parts: SQLWrapper[] = [];
  if (range.start !== undefined) parts.push(gte(column, range.start));
  if (range.end !== undefined) parts.push(lte(column, range.end));
  return parts.length === 0 ? undefined : and(...parts);
}

/** Calendar date (IST) of an ISO timestamp or date string. Passes plain dates through. */
export function toIstDate(value: string): string {
  if (value.length === 10) return value;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value.slice(0, 10);
  return todayIST(new Date(ms));
}

/** UTC timestamp (same format as stored `created_at`) of 00:00 IST on `date`. */
export function istStartUtc(date: string): string {
  return new Date(`${date}T00:00:00+05:30`).toISOString();
}

/** Drop `undefined` values so partial updates never overwrite columns with NULL. */
export function pickDefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function assertPositiveInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new DbError("invalid", `${label} must be a positive whole number`);
  }
}

export function assertNonNegativeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DbError("invalid", `${label} must be a non-negative whole number`);
  }
}

export function clampLimit(limit: number | undefined, dflt = 50, max = 100): number {
  if (limit === undefined || !Number.isFinite(limit)) return dflt;
  return Math.min(Math.max(1, Math.floor(limit)), max);
}

/** Escape `%`, `_` and `\` for a LIKE pattern used with `ESCAPE '\'`. */
export function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
