/**
 * Indian financial-year and calendar helpers.
 *
 * - Dates are ISO `YYYY-MM-DD` strings interpreted in IST (Asia/Kolkata). They carry no time
 *   zone, so comparisons are plain string comparisons.
 * - Financial year runs April to March and is labelled by both calendar years: "2026-27" is
 *   2026-04-01 .. 2027-03-31. Quarters: Q1 Apr-Jun, Q2 Jul-Sep, Q3 Oct-Dec, Q4 Jan-Mar.
 * - Month keys are `YYYY-MM`.
 */

export type IsoDate = string;
export type MonthKey = string;
export type FyLabel = string;

/** Inclusive on both ends. */
export interface DateRange {
  start: IsoDate;
  end: IsoDate;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const FY_RE = /^(\d{4})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isValidDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** Parse and validate a `YYYY-MM-DD` string. Throws `RangeError` when invalid. */
export function parseDate(value: string): { year: number; month: number; day: number } {
  if (!isValidDate(value)) throw new RangeError(`Invalid date (expected YYYY-MM-DD): "${value}"`);
  const m = DATE_RE.exec(value)!;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function parseMonthKey(key: string): { year: number; month: number } {
  const m = MONTH_RE.exec(key);
  const month = m ? Number(m[2]) : 0;
  if (!m || month < 1 || month > 12) {
    throw new RangeError(`Invalid month key (expected YYYY-MM): "${key}"`);
  }
  return { year: Number(m[1]), month };
}

export function makeDate(year: number, month: number, day: number): IsoDate {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function toUtcMs(date: IsoDate): number {
  const { year, month, day } = parseDate(date);
  return Date.UTC(year, month - 1, day);
}

/** Today's date in IST. `now` is injectable for tests and cron jobs. */
export function todayIST(now: Date = new Date()): IsoDate {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((toUtcMs(b) - toUtcMs(a)) / MS_PER_DAY);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(toUtcMs(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

export function inRange(date: IsoDate, range: DateRange): boolean {
  return date >= range.start && date <= range.end;
}

/** Month key (`YYYY-MM`) for a date. */
export function monthKey(date: IsoDate): MonthKey {
  const { year, month } = parseDate(date);
  return `${String(year).padStart(4, "0")}-${pad2(month)}`;
}

/** First and last day of a month key. */
export function monthRange(key: MonthKey): DateRange {
  const { year, month } = parseMonthKey(key);
  return { start: makeDate(year, month, 1), end: makeDate(year, month, daysInMonth(year, month)) };
}

/** Shift a month key by `n` months (negative goes back). */
export function addMonths(key: MonthKey, n: number): MonthKey {
  if (!Number.isInteger(n)) throw new RangeError("addMonths expects an integer");
  const { year, month } = parseMonthKey(key);
  const index = year * 12 + (month - 1) + n;
  const y = Math.floor(index / 12);
  return `${String(y).padStart(4, "0")}-${pad2(index - y * 12 + 1)}`;
}

/** Month keys from `from` to `to` inclusive. */
export function monthsBetween(from: MonthKey, to: MonthKey): MonthKey[] {
  const out: MonthKey[] = [];
  for (let k = from; k <= to; k = addMonths(k, 1)) out.push(k);
  return out;
}

function fyLabelFromStartYear(startYear: number): FyLabel {
  return `${String(startYear).padStart(4, "0")}-${pad2((startYear + 1) % 100)}`;
}

/** Financial year label for a date: 2027-03-31 -> "2026-27", 2027-04-01 -> "2027-28". */
export function fyOf(date: IsoDate): FyLabel {
  const { year, month } = parseDate(date);
  return fyLabelFromStartYear(month >= 4 ? year : year - 1);
}

/** Calendar year in which the FY starts. Throws if the label is malformed. */
export function fyStartYear(label: FyLabel): number {
  const m = FY_RE.exec(label);
  if (!m) throw new RangeError(`Invalid FY label (expected "2026-27"): "${label}"`);
  const startYear = Number(m[1]);
  if (Number(m[2]) !== (startYear + 1) % 100) {
    throw new RangeError(`Invalid FY label (years are not consecutive): "${label}"`);
  }
  return startYear;
}

/** Inclusive date range of a financial year: "2026-27" -> 2026-04-01 .. 2027-03-31. */
export function fyRange(label: FyLabel): DateRange {
  const y = fyStartYear(label);
  return { start: makeDate(y, 4, 1), end: makeDate(y + 1, 3, 31) };
}

/** The twelve month keys of a financial year, April first. */
export function fyMonths(label: FyLabel): MonthKey[] {
  const y = fyStartYear(label);
  return monthsBetween(`${String(y).padStart(4, "0")}-04`, `${String(y + 1).padStart(4, "0")}-03`);
}

export function addFy(label: FyLabel, n: number): FyLabel {
  return fyLabelFromStartYear(fyStartYear(label) + n);
}

/** Financial quarter of a date: 2026-05-10 -> { fy: "2026-27", q: 1 }, 2027-02-01 -> q 4. */
export function quarterOf(date: IsoDate): { fy: FyLabel; q: 1 | 2 | 3 | 4 } {
  const { month } = parseDate(date);
  const fiscalMonthIndex = (month + 8) % 12; // Apr -> 0 ... Mar -> 11
  return { fy: fyOf(date), q: (Math.floor(fiscalMonthIndex / 3) + 1) as 1 | 2 | 3 | 4 };
}

export const MONTH_NAMES_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "2026-04" -> "Apr 2026". */
export function monthLabel(key: MonthKey): string {
  const { year, month } = parseMonthKey(key);
  return `${MONTH_NAMES_SHORT[month - 1]} ${year}`;
}
