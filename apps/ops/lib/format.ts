/**
 * Formatting and financial-year helpers used by the UI.
 *
 * Money maths, GST, FY logic and INR formatting come from `@aurelia/core` (re-exported here so
 * UI code has one import). Only presentation helpers that core does not provide live below.
 * Money is integer paise everywhere; never pass rupees to these functions.
 */
import {
  addDays,
  addFy,
  addMonths,
  formatINR,
  formatIndianInt,
  fyMonths,
  fyOf,
  fyRange,
  fyStartYear,
  monthLabel,
  todayIST,
  type FyLabel,
  type IsoDate,
  type MonthKey,
  type Paise,
} from "@aurelia/core";

export {
  addFy,
  formatINR,
  fyMonths,
  fyOf,
  fyRange,
  fyStartYear,
  todayIST,
  type FyLabel,
  type IsoDate,
  type MonthKey,
  type Paise,
};

export type { FormatINROptions } from "@aurelia/core";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Indian digit grouping of a non-negative integer string: "1234567" -> "12,34,567". */
export function groupIndian(digits: string): string {
  return formatIndianInt(Number(digits));
}

/** "12.4%" with one decimal; null renders a dash. */
export function formatPercent(value: number | null, options: { sign?: boolean } = {}): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const text = `${Math.abs(value).toFixed(1)}%`;
  if (value < 0) return `-${text}`;
  return options.sign && value > 0 ? `+${text}` : text;
}

/** Basis points as a percent: 2500 -> "25.0%". */
export function formatBp(bp: number | null, options: { sign?: boolean } = {}): string {
  return formatPercent(bp === null ? null : bp / 100, options);
}

export function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return formatIndianInt(Math.round(value));
}

export function formatMonths(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value.toFixed(1)} mo`;
}

/** Minutes as "2h 05m" (or "45m"). */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : `${h}h ${String(m).padStart(2, "0")}m`;
}

/** Hours with up to one decimal: 152 -> "152", 12.5 -> "12.5". */
export function formatHours(hours: number): string {
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

function parseIso(date: IsoDate): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!match) throw new RangeError(`Invalid ISO date: "${date}"`);
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** "Wed 16 Dec" (weekday from the date-only value in UTC; no timezone drift). */
export function formatDay(date: IsoDate): string {
  const { y, m, d } = parseIso(date);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS[m - 1]}`;
}

/** "16 Dec 2026" (accepts a timestamp too; uses its calendar date). */
export function formatDate(date: IsoDate): string {
  const { y, m, d } = parseIso(date);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "2026-04" -> "Apr" */
export function monthShort(key: MonthKey): string {
  const m = Number(key.slice(5, 7));
  return MONTHS[m - 1] ?? key;
}

/** "2026-04" -> "Apr 2026" */
export function monthLong(key: MonthKey): string {
  return monthLabel(key);
}

export function isFyLabel(value: string): boolean {
  try {
    fyStartYear(value);
    return true;
  } catch {
    return false;
  }
}

/** Resolve the `fy` search param, falling back to the current FY for anything invalid. */
export function resolveFy(
  param: string | string[] | undefined,
  today: IsoDate = todayIST(),
): FyLabel {
  const value = Array.isArray(param) ? param[0] : param;
  return value !== undefined && isFyLabel(value) ? value : fyOf(today);
}

/** FY options for the selector: the current FY and the two before it. */
export function fyOptions(today: IsoDate = todayIST()): FyLabel[] {
  const current = fyOf(today);
  return [0, -1, -2].map((n) => addFy(current, n));
}

/** First search-param value as a string, or undefined. */
export function firstParam(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return v === undefined || v === "" ? undefined : v;
}

/** The IST date range covered by a financial year. */
export function fyDateRange(fy: FyLabel): { start: IsoDate; end: IsoDate } {
  return fyRange(fy);
}

/** Last calendar day of a month: "2026-11" -> "2026-11-30". */
export function monthEnd(month: MonthKey): IsoDate {
  return addDays(`${addMonths(month, 1)}-01`, -1);
}

export function monthRange(month: MonthKey): { start: IsoDate; end: IsoDate } {
  return { start: `${month}-01`, end: monthEnd(month) };
}
