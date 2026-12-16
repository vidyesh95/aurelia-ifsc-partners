/** Shared test fixtures (not exported from the package). */
import { ACCOUNT_CODES } from "../accounts.ts";
import { expense, income, capitalIn, type EntryDraft } from "../ledger.ts";
import type { KpiInputs } from "../kpis.ts";
import { parseRupees } from "../money.ts";
import { toLedgerLines, type LedgerLine } from "../reports.ts";

export const rs = parseRupees;

export function ledgerFrom(entries: readonly EntryDraft[]): LedgerLine[] {
  return entries.flatMap((e, i) => toLedgerLines(e, `e${i + 1}`));
}

/** Non-GST-registered income for simple month-by-month fixtures. */
export function inc(
  date: string,
  rupees: number,
  revenueAccount: string = ACCOUNT_CODES.REV_SUBSCRIPTIONS,
  productId?: string,
): EntryDraft {
  return income({
    date,
    memo: "sale",
    amount: rs(String(rupees)),
    amountIncludesGst: false,
    gstRegistered: false,
    revenueAccount,
    ...(productId ? { productId } : {}),
  });
}

export function exp(
  date: string,
  rupees: number,
  expenseAccount: string,
  productId?: string,
): EntryDraft {
  return expense({
    date,
    memo: "cost",
    amount: rs(String(rupees)),
    amountIncludesGst: false,
    gstRegistered: false,
    claimInputCredit: false,
    expenseAccount,
    paidBy: { kind: "business" },
    ...(productId ? { productId } : {}),
  });
}

/**
 * KPI fixture, asOf 2026-12-16. Sep-Nov each lose Rs 30,000.
 * Cash 2,13,000; burn 30,000/month; runway 7.1 months; 4 active subs, MRR 10,000.
 */
export function kpiFixture(
  opts: { capital?: number; extraEntries?: EntryDraft[]; asOf?: string } = {},
): KpiInputs {
  const A = ACCOUNT_CODES;
  const entries: EntryDraft[] = [
    capitalIn({ date: "2026-04-01", memberId: "m1", amount: rs(String(opts.capital ?? 300000)) }),
    inc("2026-09-05", 10000),
    exp("2026-09-06", 20000, A.EXP_ADS_MARKETING),
    exp("2026-09-07", 5000, A.EXP_SOFTWARE),
    exp("2026-09-08", 15000, A.EXP_VIDEO_PRODUCTION),
    inc("2026-10-05", 20000),
    exp("2026-10-06", 30000, A.EXP_ADS_MARKETING),
    exp("2026-10-07", 5000, A.EXP_SOFTWARE),
    exp("2026-10-08", 15000, A.EXP_VIDEO_PRODUCTION),
    inc("2026-11-05", 30000),
    exp("2026-11-06", 30000, A.EXP_ADS_MARKETING),
    exp("2026-11-07", 6000, A.EXP_SOFTWARE),
    exp("2026-11-08", 24000, A.EXP_VIDEO_PRODUCTION),
    inc("2026-12-05", 5000),
    exp("2026-12-03", 2000, A.EXP_ADS_MARKETING),
    ...(opts.extraEntries ?? []),
  ];
  return {
    lines: ledgerFrom(entries),
    asOf: opts.asOf ?? "2026-12-16",
    subscriptions: [
      { id: "s1", status: "active", mrr: rs("1000"), startedAt: "2026-08-01" },
      { id: "s2", status: "active", mrr: rs("2000"), startedAt: "2026-09-10" },
      {
        id: "s3",
        status: "cancelled",
        mrr: rs("1500"),
        startedAt: "2026-06-01",
        cancelledAt: "2026-12-01",
      },
      { id: "s4", status: "active", mrr: rs("3000"), startedAt: "2026-10-15" },
      { id: "s5", status: "paused", mrr: rs("1000"), startedAt: "2026-07-01" },
      {
        id: "s6",
        status: "cancelled",
        mrr: rs("1000"),
        startedAt: "2026-07-01",
        cancelledAt: "2026-10-01",
      },
      { id: "s7", status: "active", mrr: rs("4000"), startedAt: "2026-12-05" },
    ],
    contentMetrics: [
      { contentId: "c1", date: "2026-12-01", views: 5000, siteClicks: 150 },
      { contentId: "c2", date: "2026-12-10", views: 1000, siteClicks: 50 },
      { contentId: "c1", date: "2026-10-01", views: 9999, siteClicks: 999 },
    ],
    content: [
      { id: "c1", kind: "free", publishedAt: "2026-05-01" },
      { id: "c2", kind: "free", publishedAt: "2026-12-01" },
      { id: "c3", kind: "premium", publishedAt: "2026-11-01" },
      { id: "c4", kind: "premium", publishedAt: "2025-01-01" },
    ],
    workLogs: [
      { memberId: "m1", date: "2026-11-02", minutes: 600 },
      { memberId: "m2", date: "2026-12-02", minutes: 300 },
      { memberId: "m1", date: "2026-03-01", minutes: 1000 },
    ],
  };
}
