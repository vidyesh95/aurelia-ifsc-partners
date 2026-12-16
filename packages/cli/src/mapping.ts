import {
  accountByCode,
  ACCOUNT_CODES as C,
  GST_RATES_BP,
  isValidDate,
  parseRupees,
  todayIST,
} from "@aurelia/core";
import { ValidationError } from "./errors.ts";

export const EXPENSE_CATEGORIES: Readonly<Record<string, string>> = {
  production: C.EXP_VIDEO_PRODUCTION,
  equipment: C.EXP_EQUIPMENT,
  software: C.EXP_SOFTWARE,
  cloudflare: C.EXP_HOSTING,
  hosting: C.EXP_HOSTING,
  ads: C.EXP_ADS_MARKETING,
  marketing: C.EXP_ADS_MARKETING,
  contractors: C.EXP_CONTRACTORS,
  salaries: C.EXP_SALARIES,
  fees: C.EXP_GATEWAY_FEES,
  compliance: C.EXP_COMPLIANCE,
  bank: C.EXP_BANK_CHARGES,
  other: C.EXP_OTHER,
};

export const INCOME_CATEGORIES: Readonly<Record<string, string>> = {
  subscriptions: C.REV_SUBSCRIPTIONS,
  "one-time": C.REV_COURSES,
  live: C.REV_LIVE_CLASSES,
  adsense: C.REV_ADSENSE,
  sponsorship: C.REV_SPONSORSHIPS,
  affiliate: C.REV_AFFILIATE,
  other: C.REV_OTHER,
};

export type EntryKind = "expense" | "income";

/** Map an alias (`software`) or a 4-digit account code to a validated account code. */
export function resolveCategory(kind: EntryKind, input: string | undefined): string {
  const aliases = kind === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
  const raw = (input ?? "").trim().toLowerCase();
  if (raw === "") {
    throw new ValidationError(`--category is required (${describeCategories(aliases)})`);
  }
  const alias = aliases[raw];
  if (alias) return alias;
  if (/^\d{4}$/.test(raw)) {
    const account = accountByCode(raw);
    if (account?.type === kind) return raw;
    throw new ValidationError(
      `Account ${raw} is not ${account ? `an ${kind} account (it is ${account.type})` : "a known account"}. ` +
        `Valid ${kind} categories: ${describeCategories(aliases)}`,
    );
  }
  throw new ValidationError(
    `Unknown ${kind} category "${input}". Valid: ${describeCategories(aliases)}`,
  );
}

function describeCategories(aliases: Readonly<Record<string, string>>): string {
  return `${Object.entries(aliases)
    .map(([alias, code]) => `${alias}=${code}`)
    .join(", ")}, or a 4-digit account code`;
}

/** Percent (`"18"`) to basis points (`1800`); only the standard GST slabs are allowed. */
export function gstPercentToBp(input: string | number): number {
  const text = String(input).trim().replace(/%$/, "");
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new ValidationError(`Invalid --gst "${input}": expected a percentage like 18`);
  }
  const bp = Math.round(Number(text) * 100);
  if (
    Math.abs(Number(text) * 100 - bp) > 1e-6 ||
    !(GST_RATES_BP as readonly number[]).includes(bp)
  ) {
    const allowed = GST_RATES_BP.map((r) => `${r / 100}`).join(", ");
    throw new ValidationError(`Invalid --gst "${input}": allowed rates are ${allowed} (percent)`);
  }
  return bp;
}

/** `--amount` in rupees: validated with core `parseRupees`, returned canonical ("11800.00"). */
export function normalizeAmount(
  input: string | undefined,
  flag = "--amount",
): { paise: number; rupees: string } {
  if (input === undefined || input.trim() === "") {
    throw new ValidationError(`${flag} is required (rupees, e.g. 11800 or 1180.50)`);
  }
  const paise = parseRupees(input); // RangeError on bad input; mapped to exit 1 by describeError
  if (paise <= 0) throw new ValidationError(`${flag} must be greater than zero, got "${input}"`);
  const rupees = `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
  return { paise, rupees };
}

export function resolveDate(input: string | undefined, now: Date = new Date()): string {
  if (input === undefined || input === "") return todayIST(now);
  if (!isValidDate(input))
    throw new ValidationError(`Invalid --date "${input}": expected YYYY-MM-DD`);
  return input;
}

export function requireMemo(memo: string | undefined, flag = "--memo"): string {
  const text = memo?.trim() ?? "";
  if (text === "") throw new ValidationError(`${flag} is required`);
  return text;
}

export function resolvePaidBy(input: string | undefined): string {
  const value = (input ?? "business").trim();
  if (value.toLowerCase() === "business") return "business";
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return value;
  throw new ValidationError(`Invalid --paid-by "${input}": use "business" or a member email`);
}

/** Exactly one of `--hours` (decimal) or `--minutes` (integer); returns whole minutes. */
export function resolveMinutes(hours: string | undefined, minutes: string | undefined): number {
  const hasHours = hours !== undefined && hours !== "";
  const hasMinutes = minutes !== undefined && minutes !== "";
  if (hasHours === hasMinutes)
    throw new ValidationError("Provide exactly one of --hours or --minutes");
  if (hasHours) {
    if (!/^\d+(?:\.\d+)?$/.test(hours.trim())) {
      throw new ValidationError(`Invalid --hours "${hours}": expected a positive number like 1.5`);
    }
    const result = Math.round(Number(hours) * 60);
    if (result < 1) throw new ValidationError(`--hours "${hours}" is less than one minute`);
    return result;
  }
  if (!/^\d+$/.test(minutes!.trim()) || Number(minutes) < 1) {
    throw new ValidationError(`Invalid --minutes "${minutes}": expected a positive whole number`);
  }
  return Number(minutes);
}

export interface EntryFlags {
  amount?: string;
  category?: string;
  memo?: string;
  gst?: string;
  excl?: boolean;
  paidBy?: string;
  date?: string;
  inter?: boolean;
  itc?: boolean;
  ref?: string;
  product?: string;
}

interface CommonBody {
  date: string;
  amountRupees: string;
  gstRateBp?: number;
  amountIncludesGst?: boolean;
  memo: string;
  supply?: "inter";
  externalRef?: string;
}

function commonBody(flags: EntryFlags, now: Date): CommonBody {
  const { rupees } = normalizeAmount(flags.amount);
  const hasGst = flags.gst !== undefined && flags.gst !== "";
  if (flags.excl && !hasGst)
    throw new ValidationError("--excl only makes sense together with --gst");
  const ref = flags.ref?.trim();
  return {
    date: resolveDate(flags.date, now),
    amountRupees: rupees,
    // The API defaults to "excludes GST"; the CLI promises the opposite, so always say which.
    ...(hasGst
      ? { gstRateBp: gstPercentToBp(flags.gst!), amountIncludesGst: flags.excl !== true }
      : {}),
    memo: requireMemo(flags.memo),
    ...(flags.inter ? { supply: "inter" as const } : {}),
    ...(ref ? { externalRef: ref } : {}),
  };
}

export function buildExpenseBody(flags: EntryFlags, now: Date = new Date()) {
  return {
    ...commonBody(flags, now),
    expenseAccount: resolveCategory("expense", flags.category),
    paidBy: resolvePaidBy(flags.paidBy),
    // `itc` is true by default; `--no-itc` turns it off.
    ...(flags.itc === false ? { claimInputCredit: false } : {}),
  };
}

export function buildIncomeBody(flags: EntryFlags, now: Date = new Date()) {
  const product = flags.product?.trim();
  return {
    ...commonBody(flags, now),
    revenueAccount: resolveCategory("income", flags.category),
    ...(product ? { productId: product } : {}),
  };
}

export interface MemberMoneyFlags {
  member?: string;
  amount?: string;
  memo?: string;
  date?: string;
  ref?: string;
}

/** A member's email (the CLI never takes member ids): trimmed, lower-cased, shape-checked. */
export function resolveMemberEmail(input: string | undefined, flag = "--member"): string {
  const value = (input ?? "").trim();
  if (value === "") throw new ValidationError(`${flag} is required (the member's email)`);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
    throw new ValidationError(`Invalid ${flag} "${input}": expected the member's email address`);
  }
  return value.toLowerCase();
}

/**
 * Body for `POST /api/entries/capital` and `/api/entries/drawing` (money moving between a
 * partner and the business). The server picks the accounts; `--memo` and `--ref` are optional,
 * and a repeated `--ref` is a no-op (`created: false`).
 */
export function buildMemberMoneyBody(flags: MemberMoneyFlags, now: Date = new Date()) {
  const memo = flags.memo?.trim();
  const ref = flags.ref?.trim();
  return {
    date: resolveDate(flags.date, now),
    memberEmail: resolveMemberEmail(flags.member),
    amountRupees: normalizeAmount(flags.amount).rupees,
    ...(memo ? { memo } : {}),
    ...(ref ? { externalRef: ref } : {}),
  };
}

export interface WorkLogFlags {
  hours?: string;
  minutes?: string;
  note?: string;
  task?: string;
  url?: string;
  date?: string;
}

export function buildWorkLogBody(flags: WorkLogFlags, now: Date = new Date()) {
  const minutes = resolveMinutes(flags.hours, flags.minutes);
  const url = flags.url?.trim();
  if (url) {
    try {
      new URL(url);
    } catch {
      throw new ValidationError(`Invalid --url "${url}": expected a full URL`);
    }
  }
  const task = flags.task?.trim();
  return {
    date: resolveDate(flags.date, now),
    minutes,
    ...(task ? { taskId: task } : {}),
    note: requireMemo(flags.note, "--note"),
    ...(url ? { deliverableUrl: url } : {}),
  };
}

export const IDEA_CATEGORIES = ["revenue", "cost", "product", "marketing", "ops"] as const;
export type IdeaCategory = (typeof IDEA_CATEGORIES)[number];
export const IDEA_SOURCES = ["human", "ai"] as const;
export const INSIGHT_SEVERITIES = ["info", "warn", "critical"] as const;

function oneOf<T extends string>(
  flag: string,
  input: string | undefined,
  allowed: readonly T[],
): T {
  const value = (input ?? "").trim().toLowerCase();
  const match = allowed.find((a) => a === value);
  if (!match) {
    throw new ValidationError(
      `Invalid ${flag} "${input ?? ""}": expected one of ${allowed.join(", ")}`,
    );
  }
  return match;
}

/** A required 1-10 whole-number score (impact / confidence / ease). */
export function parseScore(flag: string, input: string | undefined): number {
  const text = (input ?? "").trim();
  if (text === "") throw new ValidationError(`${flag} is required (whole number 1-10)`);
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < 1 || value > 10) {
    throw new ValidationError(`Invalid ${flag} "${input}": expected a whole number from 1 to 10`);
  }
  return value;
}

function requireText(flag: string, input: string | undefined): string {
  const text = input?.trim() ?? "";
  if (text === "") throw new ValidationError(`${flag} is required`);
  return text;
}

export interface IdeaFlags {
  title?: string;
  description?: string;
  category?: string;
  impact?: string;
  confidence?: string;
  ease?: string;
  expectedMonthly?: string;
  source?: string;
}

export function buildIdeaBody(flags: IdeaFlags) {
  const expected =
    flags.expectedMonthly === undefined || flags.expectedMonthly === ""
      ? undefined
      : normalizeAmount(flags.expectedMonthly, "--expected-monthly").rupees;
  const source =
    flags.source === undefined || flags.source === ""
      ? undefined
      : oneOf("--source", flags.source, IDEA_SOURCES);
  return {
    title: requireText("--title", flags.title),
    description: requireText("--description", flags.description),
    category: oneOf("--category", flags.category, IDEA_CATEGORIES),
    impact: parseScore("--impact", flags.impact),
    confidence: parseScore("--confidence", flags.confidence),
    ease: parseScore("--ease", flags.ease),
    ...(expected ? { expectedMonthlyRupees: expected } : {}),
    ...(source ? { source } : {}),
  };
}

export interface InsightFlags {
  title?: string;
  body?: string;
  severity?: string;
}

export function buildInsightBody(flags: InsightFlags) {
  return {
    title: requireText("--title", flags.title),
    body: requireText("--body", flags.body),
    severity: oneOf("--severity", flags.severity || "info", INSIGHT_SEVERITIES),
  };
}
