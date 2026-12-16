import {
  ACCOUNT_CODES,
  budgetVsActual,
  fyMonths,
  fyRange,
  gstSummary,
  income,
  memberBalances,
  monthlyPnl,
  monthRange,
  parseRupees,
  pnlByProduct,
  profitAndLoss,
  computeKpis,
} from "@aurelia/core";
import {
  demoSeedSql,
  getLedgerLines,
  listAccounts,
  listBudgets,
  loadKpiInputs,
  postEntry,
  toAccountDef,
  upsertBudgets,
  type Db,
} from "@aurelia/db";
import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { balancesReport, budgetReport, gstReport, kpiReport, pnlReport } from "./reports";

const AS_OF = "2026-12-15";
const FYS = ["2026-27", "2025-26", "2024-25"];
let db: Db;
let d1: TestD1;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  await d1.exec(demoSeedSql(AS_OF));
  // The demo seed is not GST registered; add GST-bearing sales and a purchase so the GST
  // summary has real numbers in several months, including an inter-state (IGST) one.
  const actor = { actorId: null };
  for (const [date, supply] of [
    ["2026-05-10", "intra"],
    ["2026-07-22", "intra"],
    ["2026-07-30", "inter"],
    ["2026-11-02", "intra"],
  ] as const) {
    await postEntry(
      db,
      income({
        date,
        memo: `GST sale ${date}`,
        amount: parseRupees("11800"),
        amountIncludesGst: true,
        gstRegistered: true,
        gstRateBp: 1800,
        supply,
        depositAccount: ACCOUNT_CODES.BANK,
        revenueAccount: ACCOUNT_CODES.REV_COURSES,
      }),
      actor,
    );
  }
});

/** The old path: every raw journal line into the core functions. */
async function reference(fy: string) {
  const range = fyRange(fy);
  const lines = await getLedgerLines(db, range);
  const defs = (await listAccounts(db, { includeInactive: true })).map(toAccountDef);
  return { lines, range, defs };
}

describe("report pages use SQL totals and match the raw-line computation", () => {
  it.each(FYS)("P&L for %s", async (fy) => {
    const { lines, range, defs } = await reference(fy);
    const pnl = profitAndLoss(lines, range, defs);
    const report = await pnlReport(db, fy);
    expect(report.months).toEqual(monthlyPnl(lines, fyMonths(fy)));
    expect(report.totals).toEqual({
      income: pnl.income,
      expenses: pnl.expenses,
      net: pnl.net,
      marginBp: pnl.marginBp,
    });
    expect(report.byAccount).toEqual(
      pnl.byAccount.map((a) => ({ code: a.code, name: a.name, type: a.type, amount: a.amount })),
    );
    expect(report.byProduct).toEqual(pnlByProduct(lines, range));
    if (fy === "2026-27") expect(report.totals.income).toBeGreaterThan(0);
  });

  it.each(FYS)("GST summary for %s, total and per month", async (fy) => {
    const { lines, range, defs } = await reference(fy);
    const report = await gstReport(db, fy);
    expect(report.total).toEqual(gstSummary(lines, range, defs));
    expect(report.months).toEqual(
      fyMonths(fy).map((month) => ({
        month,
        summary: gstSummary(lines, monthRange(month), defs),
      })),
    );
    if (fy === "2026-27") {
      expect(report.total.outputTax).toBeGreaterThan(0);
      expect(report.total.byHead.igst.output).toBeGreaterThan(0);
      expect(report.months.filter((m) => m.summary.outputTax > 0).length).toBeGreaterThan(2);
    }
  });

  it("budget vs actual", async () => {
    await upsertBudgets(
      db,
      [
        { month: "2026-10", accountCode: ACCOUNT_CODES.EXP_SOFTWARE, amountPaise: 100_000 },
        { month: "2026-11", accountCode: ACCOUNT_CODES.EXP_SOFTWARE, amountPaise: 100_000 },
        { month: "2026-11", accountCode: ACCOUNT_CODES.REV_COURSES, amountPaise: 9_000_000 },
        { month: "2026-12", accountCode: ACCOUNT_CODES.EXP_ADS_MARKETING, amountPaise: 500_000 },
      ],
      { actorId: null },
    );
    const { lines } = await reference("2026-27");
    const months = fyMonths("2026-27");
    const expected = budgetVsActual(lines, await listBudgets(db, months), months);
    expect(expected.length).toBe(4);
    expect(expected.some((r) => r.actual !== 0)).toBe(true);
    expect(await budgetReport(db, "2026-27")).toEqual(expected);
  });

  it.each(["2026-12-15", "2026-06-30", "2025-01-01"])("member balances as of %s", async (asOf) => {
    const expected = memberBalances(await getLedgerLines(db, { end: asOf }), asOf);
    expect(await balancesReport(db, asOf)).toEqual(expected);
    if (asOf === "2026-12-15") expect(expected.length).toBeGreaterThan(0);
  });

  it.each(["2026-12-15", "2026-04-20", "2027-03-31", "2025-03-31"])(
    "KPIs as of %s",
    async (asOf) => {
      const defs = (await listAccounts(db, { includeInactive: true })).map(toAccountDef);
      const expected = computeKpis(await loadKpiInputs(db, asOf), defs);
      expect((await kpiReport(db, asOf)).kpis).toEqual(expected);
    },
  );
});

describe("report requests stay within the free-plan budget", () => {
  it("each report needs at most ~10 D1 queries", async () => {
    const run: Array<[string, () => Promise<unknown>]> = [
      ["pnl", () => pnlReport(db, "2026-27")],
      ["gst", () => gstReport(db, "2026-27")],
      ["budget", () => budgetReport(db, "2026-27")],
      ["balances", () => balancesReport(db, AS_OF)],
      ["kpis", () => kpiReport(db, AS_OF)],
    ];
    for (const [name, fn] of run) {
      d1.resetQueryCount();
      await fn();
      expect(d1.queryCount, name).toBeLessThanOrEqual(10);
    }
  });
});
