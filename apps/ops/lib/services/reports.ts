/**
 * Report assembly from the ledger, shared by finance pages and the JSON API.
 *
 * Reports never load raw journal lines: the sums are done in SQL (`getAccountTotals`,
 * `getMemberAccountTotals`), so a request reads months x accounts rows, not one per sale, and
 * costs 2-3 D1 queries (Workers free plan: 10 ms CPU, 50 queries). The aggregated rows are
 * LedgerLine-shaped (dated the 1st of their month, or `asOf`), which is all core's report
 * functions need for whole-month windows; reports.test.ts proves the results equal the
 * raw-line computation.
 */
import {
  budgetVsActual,
  fyMonths,
  fyRange,
  gstSummary,
  memberBalances,
  monthlyPnl,
  monthRange,
  pnlByProduct,
  profitAndLoss,
  type BudgetVsActualRow,
  type GstSummary,
  type Kpis,
  type MemberBalance,
  type MonthlyPnlRow,
  type ProductPnlRow,
} from "@aurelia/core";
import {
  accountTotalsToLines,
  getAccountTotals,
  getMemberAccountTotals,
  listAccounts,
  listBudgets,
  loadKpis,
  toAccountDef,
  type Db,
} from "@aurelia/db";

export interface PnlReport {
  fy: string;
  months: MonthlyPnlRow[];
  totals: { income: number; expenses: number; net: number; marginBp: number | null };
  byAccount: Array<{ code: string; name: string; type: string; amount: number }>;
  byProduct: ProductPnlRow[];
}

export async function pnlReport(db: Db, fy: string): Promise<PnlReport> {
  const range = fyRange(fy);
  const [totals, accounts] = await Promise.all([
    getAccountTotals(db, {
      range,
      by: "month",
      productId: true,
      types: ["income", "expense"],
    }),
    listAccounts(db, { includeInactive: true }),
  ]);
  const lines = accountTotalsToLines(totals, range.end);
  const defs = accounts.map(toAccountDef);
  const pnl = profitAndLoss(lines, range, defs);
  return {
    fy,
    months: monthlyPnl(lines, fyMonths(fy)),
    totals: { income: pnl.income, expenses: pnl.expenses, net: pnl.net, marginBp: pnl.marginBp },
    byAccount: pnl.byAccount.map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      amount: a.amount,
    })),
    byProduct: pnlByProduct(lines, range),
  };
}

export interface GstReport {
  fy: string;
  total: GstSummary;
  /** Per month of the FY, April first. */
  months: Array<{ month: string; summary: GstSummary }>;
}

export async function gstReport(db: Db, fy: string): Promise<GstReport> {
  const range = fyRange(fy);
  const [totals, accounts] = await Promise.all([
    getAccountTotals(db, { range, by: "month", gstOnly: true }),
    listAccounts(db, { includeInactive: true }),
  ]);
  const lines = accountTotalsToLines(totals, range.end);
  const defs = accounts.map(toAccountDef);
  const months = fyMonths(fy).map((month) => ({
    month,
    summary: gstSummary(lines, monthRange(month), defs),
  }));
  return { fy, total: gstSummary(lines, range, defs), months };
}

export async function budgetReport(db: Db, fy: string): Promise<BudgetVsActualRow[]> {
  const months = fyMonths(fy);
  const range = fyRange(fy);
  const [totals, budgets] = await Promise.all([
    getAccountTotals(db, { range, by: "month" }),
    listBudgets(db, months),
  ]);
  return budgetVsActual(accountTotalsToLines(totals, range.end), budgets, months);
}

export async function balancesReport(db: Db, asOf: string): Promise<MemberBalance[]> {
  const rows = await getMemberAccountTotals(db, asOf);
  const lines = rows.map((r) => ({
    entryId: "aggregate",
    date: asOf,
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: r.debit,
    credit: r.credit,
    memberId: r.memberId,
  }));
  return memberBalances(lines, asOf);
}

export async function kpiReport(db: Db, asOf: string): Promise<{ asOf: string; kpis: Kpis }> {
  return { asOf, kpis: await loadKpis(db, asOf) };
}
