/**
 * CSV parsing for imports: generic bank statements, Razorpay settlement reports, YouTube
 * AdSense earnings and YouTube Studio per-video metrics. Pure functions (no I/O except
 * `sha256Hex`, which uses Web Crypto), so they run in Node tests and in workerd.
 *
 * Parsers never throw on bad rows: they return `problems` so the preview can show them.
 */
import { isValidDate, makeDate, parseRupees, type Paise } from "@aurelia/core";
import Papa from "papaparse";

export interface ParsedCsv {
  headers: string[];
  rows: Array<Record<string, string>>;
  /** 1-based file line of each row (header is line 1). */
  lines: number[];
}

export interface RowProblem {
  line: number;
  message: string;
}

/** Hard limits so one upload cannot exhaust a Worker. */
export const IMPORT_LIMITS = { maxBytes: 1_000_000, maxRows: 2000 } as const;

export function parseCsv(text: string): ParsedCsv {
  const clean = text.replace(/^﻿/, "");
  const result = Papa.parse<Record<string, string>>(clean, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });
  const headers = (result.meta.fields ?? []).filter((h) => h !== "");
  const rows: Array<Record<string, string>> = [];
  const lines: number[] = [];
  result.data.forEach((row, i) => {
    rows.push(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v ?? "").trim()])));
    lines.push(i + 2);
  });
  return { headers, rows, lines };
}

/** "Settlement ID" -> "settlementid". */
export function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** First header whose normalised form equals (or, with `loose`, contains) a candidate. */
export function pickColumn(
  headers: readonly string[],
  candidates: readonly string[],
  loose = false,
): string | undefined {
  const normalized = headers.map((h) => [h, normHeader(h)] as const);
  for (const c of candidates) {
    const hit = normalized.find(([, n]) => n === c);
    if (hit) return hit[0];
  }
  if (loose) {
    for (const c of candidates) {
      const hit = normalized.find(([, n]) => n.includes(c));
      if (hit) return hit[0];
    }
  }
  return undefined;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/**
 * Dates seen in Indian bank and payment exports: 2026-12-10, 10/12/2026 (day first), 10-12-26,
 * "10 Dec 2026", "Dec 10, 2026", 2026-12-10 14:22:11, and epoch seconds. Returns null when the
 * text is not a real date.
 */
export function parseFlexibleDate(input: string): string | null {
  const s = input.trim();
  if (s === "") return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s))) return checked(+m[1]!, +m[2]!, +m[3]!);
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[T\s].*)?$/.exec(s))) {
    const year = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return checked(year, +m[2]!, +m[1]!);
  }
  if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})$/.exec(s))) {
    const month = MONTH_INDEX[m[2]!.toLowerCase()];
    return month ? checked(+m[3]!, month, +m[1]!) : null;
  }
  if ((m = /^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})$/.exec(s))) {
    const month = MONTH_INDEX[m[1]!.toLowerCase()];
    return month ? checked(+m[3]!, month, +m[2]!) : null;
  }
  if (/^\d{10}$/.test(s)) {
    // Epoch seconds; the calendar date in IST.
    return new Date(Number(s) * 1000 + 330 * 60_000).toISOString().slice(0, 10);
  }
  return null;
}

function checked(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = makeDate(y, mo, d);
  return isValidDate(date) ? date : null;
}

/** "2026-11", "Nov 2026", "November 2026", "11/2026", "2026-11-01" -> "2026-11". */
export function parseMonth(input: string): string | null {
  const s = input.trim();
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(s)))
    return +m[2]! >= 1 && +m[2]! <= 12 ? `${m[1]}-${m[2]}` : null;
  if ((m = /^([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})$/.exec(s))) {
    const month = MONTH_INDEX[m[1]!.toLowerCase()];
    return month ? `${m[2]}-${String(month).padStart(2, "0")}` : null;
  }
  if ((m = /^(\d{1,2})\/(\d{4})$/.exec(s))) {
    return +m[1]! >= 1 && +m[1]! <= 12 ? `${m[2]}-${String(m[1]).padStart(2, "0")}` : null;
  }
  return null;
}

/** "1,234.50", "(500.00)", "₹ 99", "Rs. 10" -> paise; null for blank or unreadable. */
export function parseMoneyCell(input: string | undefined): Paise | null {
  if (input === undefined) return null;
  let s = input.trim();
  if (s === "" || s === "-") return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/\s*(dr|cr)\.?$/i, "");
  try {
    const paise = parseRupees(s);
    return negative ? -Math.abs(paise) : paise;
  } catch {
    return null;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// -- bank -------------------------------------------------------------------------------------

export interface BankMapping {
  date: string;
  narration: string;
  debit: string;
  credit: string;
}

export interface BankRow {
  line: number;
  date: string;
  narration: string;
  /** Always positive. */
  amount: Paise;
  direction: "debit" | "credit";
}

export interface BankParse {
  headers: string[];
  mapping: Partial<BankMapping>;
  rows: BankRow[];
  problems: RowProblem[];
}

const BANK_CANDIDATES = {
  date: ["date", "txndate", "transactiondate", "valuedate", "postingdate"],
  narration: [
    "narration",
    "description",
    "particulars",
    "remarks",
    "transactionremarks",
    "details",
  ],
  debit: [
    "debit",
    "withdrawal",
    "withdrawals",
    "withdrawalamt",
    "withdrawalamount",
    "dr",
    "debitamount",
  ],
  credit: ["credit", "deposit", "deposits", "depositamt", "depositamount", "cr", "creditamount"],
} as const;

/** Guess the column mapping from the headers; the user can override it in the import UI. */
export function detectBankMapping(headers: readonly string[]): Partial<BankMapping> {
  const out: Partial<BankMapping> = {};
  for (const key of ["date", "narration", "debit", "credit"] as const) {
    const col = pickColumn(headers, BANK_CANDIDATES[key], key !== "date");
    if (col) out[key] = col;
  }
  return out;
}

export function parseBankCsv(text: string, override: Partial<BankMapping> = {}): BankParse {
  const csv = parseCsv(text);
  const mapping: Partial<BankMapping> = {
    ...detectBankMapping(csv.headers),
    ...stripEmpty(override),
  };
  const problems: RowProblem[] = [];
  const rows: BankRow[] = [];
  const missing = (["date", "narration", "debit", "credit"] as const).filter(
    (k) => !mapping[k] || !csv.headers.includes(mapping[k]!),
  );
  if (missing.length > 0) {
    problems.push({
      line: 1,
      message: `Map the ${missing.join(", ")} column${missing.length > 1 ? "s" : ""}`,
    });
    return { headers: csv.headers, mapping, rows, problems };
  }
  csv.rows.forEach((row, i) => {
    const line = csv.lines[i]!;
    const date = parseFlexibleDate(row[mapping.date!] ?? "");
    if (!date)
      return void problems.push({ line, message: `Unreadable date "${row[mapping.date!] ?? ""}"` });
    const debit = parseMoneyCell(row[mapping.debit!]);
    const credit = parseMoneyCell(row[mapping.credit!]);
    const hasDebit = debit !== null && debit > 0;
    const hasCredit = credit !== null && credit > 0;
    if (hasDebit === hasCredit) {
      return void problems.push({
        line,
        message: hasDebit ? "Both debit and credit are filled" : "No debit or credit amount",
      });
    }
    rows.push({
      line,
      date,
      narration: (row[mapping.narration!] ?? "").replace(/\s+/g, " ").trim(),
      amount: hasDebit ? debit! : credit!,
      direction: hasDebit ? "debit" : "credit",
    });
  });
  return { headers: csv.headers, mapping, rows, problems };
}

function stripEmpty<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== "" && v !== undefined),
  ) as Partial<T>;
}

/** `bank:<sha256 of date|amount|narration>`; the 2nd identical row in a file gets `:2`, and so on. */
export async function bankRef(
  row: Pick<BankRow, "date" | "amount" | "narration">,
  occurrence = 1,
): Promise<string> {
  const base = `bank:${await sha256Hex(`${row.date}|${row.amount}|${row.narration}`)}`;
  return occurrence <= 1 ? base : `${base}:${occurrence}`;
}

/** For each row, which occurrence (1-based) of identical date|amount|narration it is in the file. */
export function bankOccurrences(rows: readonly BankRow[]): number[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const key = `${r.date}|${r.amount}|${r.narration}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n;
  });
}

export async function bankRefs(rows: readonly BankRow[]): Promise<string[]> {
  const occurrences = bankOccurrences(rows);
  return Promise.all(rows.map((r, i) => bankRef(r, occurrences[i]!)));
}

/**
 * Suggest an account code for a bank row from its narration. Keywords match whole words only,
 * so "coffee" is not a "fee" and "leads" is not an "ad".
 */
export function suggestBankAccount(narration: string, direction: "debit" | "credit"): string {
  const n = narration.toLowerCase();
  if (direction === "credit") {
    if (/\brazorpay\b/.test(n)) return "1100";
    return "4900";
  }
  if (/\b(gst|gstr|cgst|sgst|igst|tds|income tax|advance tax|ca|chartered)\b/.test(n))
    return "5500";
  if (/\b(razorpay|payment gateway|pg fees?)\b/.test(n)) return "5400";
  if (
    /\b(bank charges?|sms charges?|annual fees?|min(imum)? bal(ance)?|atm|chrg|charges|fees?)\b/.test(
      n,
    )
  )
    return "5600";
  if (/\b(cloudflare|aws|vercel|hosting|domain|namecheap|godaddy)\b/.test(n)) return "5110";
  if (/\b(google ads|facebook|meta ads|instagram|adwords|ads?|marketing|promo)\b/.test(n))
    return "5200";
  if (
    /\b(adobe|notion|canva|figma|saas|subscription|software|github|openai|anthropic|zoom)\b/.test(n)
  )
    return "5100";
  if (/\b(salary|payroll)\b/.test(n)) return "5310";
  if (/\b(freelanc\w*|contractor|editor|designer)\b/.test(n)) return "5300";
  return "5900";
}

export interface PartnerRef {
  id: string;
  name: string;
  type: string;
}

/**
 * The partner whose full name appears (as whole words) in a bank narration, or null when none or
 * more than one does. Used to suggest 3100 Partner drawings for money paid out to a partner.
 */
export function suggestPartner(narration: string, members: readonly PartnerRef[]): string | null {
  const n = ` ${narration
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
  const hits = members.filter((m) => {
    if (m.type !== "partner") return false;
    const name = m.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    return name.length >= 3 && n.includes(` ${name} `);
  });
  return hits.length === 1 ? hits[0]!.id : null;
}

// -- razorpay settlements ---------------------------------------------------------------------

export interface SettlementRow {
  line: number;
  settlementId: string;
  amount: Paise;
  date: string;
}

export interface SettlementParse {
  rows: SettlementRow[];
  problems: RowProblem[];
}

export function parseRazorpaySettlementCsv(text: string): SettlementParse {
  const csv = parseCsv(text);
  const problems: RowProblem[] = [];
  const rows: SettlementRow[] = [];
  const idCol =
    pickColumn(csv.headers, ["settlementid", "settlement_id", "id", "settlementutr"], false) ??
    pickColumn(csv.headers, ["settlementid"], true);
  const amountCol =
    pickColumn(csv.headers, [
      "settlementamount",
      "amount",
      "netamount",
      "settledamount",
      "netsettlementamount",
    ]) ?? pickColumn(csv.headers, ["amount"], true);
  const dateCol =
    pickColumn(csv.headers, [
      "settledat",
      "settlementdate",
      "settleddate",
      "date",
      "createdat",
      "settlementtime",
    ]) ?? pickColumn(csv.headers, ["settled", "date"], true);
  const missing = [
    ["settlement id", idCol],
    ["amount", amountCol],
    ["date", dateCol],
  ]
    .filter(([, c]) => !c)
    .map(([n]) => n);
  if (missing.length > 0) {
    problems.push({
      line: 1,
      message: `Could not find the ${missing.join(", ")} column. Is this a Razorpay settlement report?`,
    });
    return { rows, problems };
  }
  csv.rows.forEach((row, i) => {
    const line = csv.lines[i]!;
    const settlementId = (row[idCol!] ?? "").trim();
    const amount = parseMoneyCell(row[amountCol!]);
    const date = parseFlexibleDate(row[dateCol!] ?? "");
    if (!settlementId) return void problems.push({ line, message: "Missing settlement id" });
    if (amount === null || amount <= 0)
      return void problems.push({ line, message: `Invalid amount "${row[amountCol!] ?? ""}"` });
    if (!date)
      return void problems.push({ line, message: `Unreadable date "${row[dateCol!] ?? ""}"` });
    rows.push({ line, settlementId, amount, date });
  });
  return { rows, problems };
}

// -- youtube adsense --------------------------------------------------------------------------

export interface AdsenseRow {
  line: number;
  /** `YYYY-MM` */
  month: string;
  amount: Paise;
}

export interface AdsenseParse {
  rows: AdsenseRow[];
  problems: RowProblem[];
}

export function parseAdsenseCsv(text: string): AdsenseParse {
  const csv = parseCsv(text);
  const problems: RowProblem[] = [];
  const rows: AdsenseRow[] = [];
  const monthCol =
    pickColumn(csv.headers, ["month", "period", "date", "earningsmonth"]) ??
    pickColumn(csv.headers, ["month"], true);
  const amountCol =
    pickColumn(csv.headers, [
      "estimatedrevenueinr",
      "estimatedearningsinr",
      "yourrevenueinr",
      "earningsinr",
      "revenueinr",
    ]) ?? pickColumn(csv.headers, ["earning", "revenue"], true);
  if (!monthCol || !amountCol) {
    problems.push({
      line: 1,
      message:
        "Could not find the month and earnings columns. Is this a YouTube/AdSense earnings export?",
    });
    return { rows, problems };
  }
  const totals = new Map<string, { amount: Paise; line: number }>();
  csv.rows.forEach((row, i) => {
    const line = csv.lines[i]!;
    if (/^total/i.test(row[monthCol] ?? "")) return;
    const month = parseMonth(row[monthCol] ?? "");
    const amount = parseMoneyCell(row[amountCol]);
    if (!month)
      return void problems.push({ line, message: `Unreadable month "${row[monthCol] ?? ""}"` });
    if (amount === null)
      return void problems.push({ line, message: `Invalid earnings "${row[amountCol] ?? ""}"` });
    const prev = totals.get(month);
    totals.set(month, { amount: (prev?.amount ?? 0) + amount, line: prev?.line ?? line });
  });
  for (const [month, v] of [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (v.amount > 0) rows.push({ line: v.line, month, amount: v.amount });
  }
  return { rows, problems };
}

// -- youtube studio ---------------------------------------------------------------------------

export interface StudioRow {
  line: number;
  videoId: string;
  title: string;
  /** Null when the export has no date column; the importer applies a chosen date. */
  date: string | null;
  views: number;
  watchMinutes: number;
  subsGained: number;
}

export interface StudioParse {
  rows: StudioRow[];
  problems: RowProblem[];
  hasDateColumn: boolean;
}

function wholeNumber(text: string | undefined): number | null {
  if (text === undefined || text.trim() === "") return 0;
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function parseYoutubeStudioCsv(text: string): StudioParse {
  const csv = parseCsv(text);
  const problems: RowProblem[] = [];
  const rows: StudioRow[] = [];
  const idCol = pickColumn(csv.headers, ["content", "videoid", "video", "contentid"]);
  const titleCol = pickColumn(csv.headers, ["videotitle", "title"]);
  const dateCol = pickColumn(csv.headers, ["date", "day"]);
  const viewsCol = pickColumn(csv.headers, ["views"]);
  const watchCol = pickColumn(csv.headers, ["watchtimehours", "watchtime"], true);
  const subsCol = pickColumn(csv.headers, ["subscribers", "subscribersgained", "subs"]);
  if (!idCol || !viewsCol) {
    problems.push({
      line: 1,
      message:
        "Could not find the video id (Content) and Views columns. Is this a YouTube Studio per-video export?",
    });
    return { rows, problems, hasDateColumn: false };
  }
  csv.rows.forEach((row, i) => {
    const line = csv.lines[i]!;
    const videoId = (row[idCol] ?? "").trim();
    if (!videoId || /^total$/i.test(videoId)) return;
    const views = wholeNumber(row[viewsCol]);
    if (views === null)
      return void problems.push({ line, message: `Invalid views "${row[viewsCol] ?? ""}"` });
    let watchMinutes = 0;
    if (watchCol) {
      const hours = Number((row[watchCol] ?? "0").replace(/,/g, ""));
      if (!Number.isFinite(hours) || hours < 0)
        return void problems.push({ line, message: `Invalid watch time "${row[watchCol] ?? ""}"` });
      watchMinutes = Math.round(hours * 60);
    }
    const subs = subsCol ? wholeNumber(row[subsCol]?.replace(/^\+/, "")) : 0;
    if (subs === null)
      return void problems.push({
        line,
        message: `Invalid subscribers "${subsCol ? (row[subsCol] ?? "") : ""}"`,
      });
    let date: string | null = null;
    if (dateCol) {
      date = parseFlexibleDate(row[dateCol] ?? "");
      if (!date)
        return void problems.push({ line, message: `Unreadable date "${row[dateCol] ?? ""}"` });
    }
    rows.push({
      line,
      videoId,
      title: titleCol ? (row[titleCol] ?? "") : "",
      date,
      views,
      watchMinutes,
      subsGained: subs,
    });
  });
  return { rows, problems, hasDateColumn: dateCol !== undefined };
}
