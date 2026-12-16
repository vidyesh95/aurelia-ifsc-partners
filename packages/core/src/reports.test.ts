import { describe, expect, it } from "vite-plus/test";
import { ACCOUNT_CODES as A } from "./accounts.ts";
import {
  capitalIn,
  expense,
  income,
  razorpayPayment,
  razorpayRefund,
  razorpaySettlement,
  reimburse,
} from "./ledger.ts";
import { parseRupees as rs } from "./money.ts";
import {
  balances,
  budgetVsActual,
  cashBalance,
  expensesByGroup,
  gstSummary,
  memberBalances,
  monthlyPnl,
  pnlByProduct,
  profitAndLoss,
  toLedgerLines,
} from "./reports.ts";
import { ledgerFrom } from "./testing/fixtures.ts";

const entries = [
  capitalIn({ date: "2026-04-01", memberId: "m1", amount: rs("500000") }),
  capitalIn({ date: "2026-04-02", memberId: "m2", amount: rs("300000") }),
  income({
    date: "2026-10-05",
    memo: "sale",
    amount: rs("11800"),
    amountIncludesGst: true,
    gstRateBp: 1800,
    supply: "intra",
    revenueAccount: A.REV_COURSES,
    productId: "p1",
  }),
  income({
    date: "2026-11-10",
    memo: "sub",
    amount: rs("23600"),
    amountIncludesGst: true,
    gstRateBp: 1800,
    supply: "inter",
    revenueAccount: A.REV_SUBSCRIPTIONS,
    productId: "p1",
  }),
  expense({
    date: "2026-10-15",
    memo: "saas",
    amount: rs("5900"),
    amountIncludesGst: true,
    gstRateBp: 1800,
    supply: "inter",
    claimInputCredit: true,
    expenseAccount: A.EXP_SOFTWARE,
    paidBy: { kind: "business" },
  }),
  expense({
    date: "2026-11-20",
    memo: "edit",
    amount: rs("3000"),
    amountIncludesGst: false,
    gstRateBp: 0,
    supply: "intra",
    claimInputCredit: false,
    expenseAccount: A.EXP_VIDEO_PRODUCTION,
    paidBy: { kind: "member", memberId: "m1" },
    productId: "p1",
  }),
  reimburse({ date: "2026-11-25", memberId: "m1", amount: rs("1000") }),
];
const lines = ledgerFrom(entries);
const range = { start: "2026-10-01", end: "2026-11-30" };

describe("profitAndLoss", () => {
  it("totals income, expenses and margin", () => {
    const pnl = profitAndLoss(lines, range);
    expect(pnl.income).toBe(rs("30000"));
    expect(pnl.expenses).toBe(rs("8000"));
    expect(pnl.net).toBe(rs("22000"));
    expect(pnl.marginBp).toBe(7333);
    expect(pnl.byAccount.map((a) => [a.code, a.amount])).toEqual(
      [
        [A.REV_SUBSCRIPTIONS, rs("20000")],
        [A.REV_COURSES, rs("10000")],
        [A.EXP_VIDEO_PRODUCTION, rs("3000")],
        [A.EXP_SOFTWARE, rs("5000")],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    expect(pnl.byAccount.find((a) => a.code === A.REV_COURSES)?.name).toBe("Course one-time sales");
  });
  it("respects the date range and returns null margin without income", () => {
    const oct = profitAndLoss(lines, { start: "2026-10-01", end: "2026-10-31" });
    expect(oct.net).toBe(rs("5000"));
    const empty = profitAndLoss(lines, { start: "2026-06-01", end: "2026-06-30" });
    expect(empty).toEqual({ income: 0, expenses: 0, net: 0, marginBp: null, byAccount: [] });
  });
  it("nets refunds against income", () => {
    const withRefund = ledgerFrom([
      income({
        date: "2026-10-05",
        memo: "s",
        amount: 1_000_000,
        amountIncludesGst: false,
        gstRegistered: false,
        revenueAccount: A.REV_COURSES,
      }),
      razorpayPayment({
        date: "2026-10-06",
        paymentId: "p",
        gross: 118_000,
        fee: 0,
        feeTax: 0,
        gstRateBp: 1800,
        supply: "inter",
        revenueAccount: A.REV_COURSES,
      }),
      razorpayRefund({
        date: "2026-10-07",
        refundId: "r",
        amount: 59_000,
        gstRateBp: 1800,
        supply: "inter",
        revenueAccount: A.REV_COURSES,
      }),
    ]);
    expect(profitAndLoss(withRefund, range).income).toBe(1_050_000);
  });
});

describe("monthlyPnl", () => {
  it("returns one row per month including empty ones", () => {
    expect(monthlyPnl(lines, ["2026-09", "2026-10", "2026-11"])).toEqual([
      { month: "2026-09", income: 0, expenses: 0, net: 0 },
      { month: "2026-10", income: rs("10000"), expenses: rs("5000"), net: rs("5000") },
      { month: "2026-11", income: rs("20000"), expenses: rs("3000"), net: rs("17000") },
    ]);
  });
});

describe("pnlByProduct and expensesByGroup", () => {
  it("groups by product with an untagged bucket", () => {
    const rows = pnlByProduct(lines, range);
    expect(rows).toEqual([
      {
        productId: "p1",
        income: rs("30000"),
        expenses: rs("3000"),
        net: rs("27000"),
        marginBp: 9000,
      },
      { productId: null, income: 0, expenses: rs("5000"), net: rs("-5000"), marginBp: null },
    ]);
  });
  it("groups expenses largest first", () => {
    expect(expensesByGroup(lines, range)).toEqual([
      { group: "Software & hosting", amount: rs("5000") },
      { group: "Production", amount: rs("3000") },
    ]);
  });
});

describe("balances and cash", () => {
  it("signs balances by normal side", () => {
    const b = balances(lines, "2026-11-30");
    expect(b.get(A.BANK)).toBe(rs("828500"));
    expect(b.get(A.PARTNER_CAPITAL)).toBe(rs("800000"));
    expect(b.get(A.REIMBURSEMENTS_PAYABLE)).toBe(rs("2000"));
    expect(b.get(A.EXP_SOFTWARE)).toBe(rs("5000"));
    expect(b.get(A.INPUT_IGST)).toBe(rs("900"));
  });
  it("only counts lines up to asOf", () => {
    expect(balances(lines, "2026-10-01").get(A.REV_COURSES)).toBeUndefined();
    expect(cashBalance(lines, "2026-10-01")).toBe(rs("800000"));
  });
  it("cash excludes Razorpay clearing until it is settled", () => {
    const rz = ledgerFrom([
      razorpayPayment({
        date: "2026-11-01",
        paymentId: "p",
        gross: 118_000,
        fee: 2_360,
        feeTax: 425,
        gstRateBp: 1800,
        supply: "inter",
        revenueAccount: A.REV_COURSES,
      }),
    ]);
    expect(cashBalance(rz, "2026-11-30")).toBe(0);
    expect(balances(rz, "2026-11-30").get(A.RAZORPAY_CLEARING)).toBe(115_215);
    const settled = [
      ...rz,
      ...ledgerFrom([
        razorpaySettlement({ date: "2026-11-05", settlementId: "s", amount: 115_215 }),
      ]).map((l) => ({ ...l, entryId: "x" })),
    ];
    expect(cashBalance(settled, "2026-11-30")).toBe(115_215);
    expect(cashBalance(settled, "2026-11-04")).toBe(0);
  });
});

describe("gstSummary", () => {
  it("nets output against input tax by head", () => {
    const g = gstSummary(lines, range);
    expect(g.outputTax).toBe(rs("5400"));
    expect(g.inputTax).toBe(rs("900"));
    expect(g.netPayable).toBe(rs("4500"));
    expect(g.byHead.cgst).toEqual({ output: rs("900"), input: 0, net: rs("900") });
    expect(g.byHead.sgst).toEqual({ output: rs("900"), input: 0, net: rs("900") });
    expect(g.byHead.igst).toEqual({ output: rs("3600"), input: rs("900"), net: rs("2700") });
  });
  it("is negative when input exceeds output", () => {
    const g = gstSummary(lines, { start: "2026-10-10", end: "2026-10-31" });
    expect(g.outputTax).toBe(0);
    expect(g.netPayable).toBe(-rs("900"));
  });
});

describe("memberBalances", () => {
  it("tracks capital, drawings and reimbursables per member", () => {
    expect(memberBalances(lines)).toEqual([
      { memberId: "m1", capital: rs("500000"), drawings: 0, reimbursable: rs("2000") },
      { memberId: "m2", capital: rs("300000"), drawings: 0, reimbursable: 0 },
    ]);
    expect(memberBalances(lines, "2026-11-22").find((m) => m.memberId === "m1")?.reimbursable).toBe(
      rs("3000"),
    );
  });
});

describe("budgetVsActual", () => {
  it("compares budget to actual per month and account", () => {
    const rows = budgetVsActual(
      lines,
      [
        { month: "2026-10", accountCode: A.EXP_SOFTWARE, amount: rs("4000") },
        { month: "2026-11", accountCode: A.REV_SUBSCRIPTIONS, amount: rs("25000") },
        { month: "2026-09", accountCode: A.EXP_SOFTWARE, amount: rs("1000") },
        { month: "2026-12", accountCode: A.EXP_SOFTWARE, amount: 0 },
      ],
      ["2026-10", "2026-11", "2026-12"],
    );
    expect(rows).toEqual([
      {
        month: "2026-10",
        accountCode: A.EXP_SOFTWARE,
        budget: rs("4000"),
        actual: rs("5000"),
        variance: rs("1000"),
        usedBp: 12_500,
      },
      {
        month: "2026-11",
        accountCode: A.REV_SUBSCRIPTIONS,
        budget: rs("25000"),
        actual: rs("20000"),
        variance: rs("-5000"),
        usedBp: 8000,
      },
      {
        month: "2026-12",
        accountCode: A.EXP_SOFTWARE,
        budget: 0,
        actual: 0,
        variance: 0,
        usedBp: null,
      },
    ]);
  });
});

describe("toLedgerLines", () => {
  it("rejects unknown accounts and carries member/product tags", () => {
    const l = toLedgerLines(entries[5]!, "e6");
    expect(l.find((x) => x.accountCode === A.REIMBURSEMENTS_PAYABLE)?.memberId).toBe("m1");
    expect(l.find((x) => x.accountCode === A.EXP_VIDEO_PRODUCTION)?.productId).toBe("p1");
    expect(() =>
      toLedgerLines({ ...entries[0]!, lines: [{ accountCode: "zzz", debit: 1, credit: 0 }] }, "x"),
    ).toThrow();
  });
});
