import { describe, expect, it } from "vite-plus/test";
import { ACCOUNT_CODES as A, INDIA_DEFAULT_ACCOUNTS } from "./accounts.ts";
import {
  assertBalanced,
  capitalIn,
  drawing,
  expense,
  income,
  LedgerError,
  razorpayPayment,
  razorpayRefund,
  razorpaySettlement,
  reimburse,
  validateEntry,
  type EntryDraft,
} from "./ledger.ts";
import { parseRupees as rs } from "./money.ts";

const sumSide = (e: EntryDraft, side: "debit" | "credit"): number =>
  e.lines.reduce((acc, l) => acc + l[side], 0);
const expectBalanced = (e: EntryDraft): void => {
  expect(validateEntry(e)).toEqual([]);
  expect(sumSide(e, "debit")).toBe(sumSide(e, "credit"));
};
const line = (e: EntryDraft, code: string) => e.lines.filter((l) => l.accountCode === code);

describe("income", () => {
  it("books an inclusive intra-state sale: Rs 11,800 at 18%", () => {
    const e = income({
      date: "2026-10-05",
      memo: "Course sale",
      amount: rs("11800"),
      amountIncludesGst: true,
      gstRateBp: 1800,
      supply: "intra",
      revenueAccount: A.REV_COURSES,
      productId: "p1",
      externalRef: "inv-1",
    });
    expectBalanced(e);
    expect(e.source).toBe("manual");
    expect(e.externalRef).toBe("inv-1");
    expect(e.lines).toEqual([
      { accountCode: A.BANK, debit: 1_180_000, credit: 0 },
      { accountCode: A.REV_COURSES, debit: 0, credit: 1_000_000, productId: "p1", gstRateBp: 1800 },
      { accountCode: A.OUTPUT_CGST, debit: 0, credit: 90_000, gstRateBp: 1800 },
      { accountCode: A.OUTPUT_SGST, debit: 0, credit: 90_000, gstRateBp: 1800 },
    ]);
  });
  it("adds tax on an exclusive inter-state sale into a custom deposit account", () => {
    const e = income({
      date: "2026-10-05",
      memo: "x",
      amount: rs("10000"),
      amountIncludesGst: false,
      gstRateBp: 1800,
      supply: "inter",
      revenueAccount: A.REV_SUBSCRIPTIONS,
      depositAccount: A.RAZORPAY_CLEARING,
    });
    expectBalanced(e);
    expect(line(e, A.RAZORPAY_CLEARING)[0]?.debit).toBe(1_180_000);
    expect(line(e, A.OUTPUT_IGST)[0]?.credit).toBe(180_000);
    expect(line(e, A.OUTPUT_CGST)).toHaveLength(0);
  });
  it("gives the odd paisa of tax to CGST", () => {
    const e = income({
      date: "2026-10-05",
      memo: "x",
      amount: 105,
      amountIncludesGst: false,
      gstRateBp: 1800,
      supply: "intra",
      revenueAccount: A.REV_OTHER,
    });
    expectBalanced(e);
    expect(line(e, A.OUTPUT_CGST)[0]?.credit).toBe(10);
    expect(line(e, A.OUTPUT_SGST)[0]?.credit).toBe(9);
  });
  it("omits GST lines at 0%", () => {
    const e = income({
      date: "2026-10-05",
      memo: "x",
      amount: 5000,
      amountIncludesGst: true,
      gstRateBp: 0,
      supply: "inter",
      revenueAccount: A.REV_ADSENSE,
    });
    expect(e.lines).toHaveLength(2);
    expectBalanced(e);
  });
  it("has no GST lines when not GST registered", () => {
    const e = income({
      date: "2026-10-05",
      memo: "x",
      amount: 11_800,
      amountIncludesGst: true,
      gstRegistered: false,
      revenueAccount: A.REV_COURSES,
    });
    expect(e.lines.map((l) => l.accountCode)).toEqual([A.BANK, A.REV_COURSES]);
    expect(e.lines[1]?.credit).toBe(11_800);
    expectBalanced(e);
  });
  it("requires rate and supply when registered, and a positive amount", () => {
    expect(() =>
      income({
        date: "2026-10-05",
        memo: "x",
        amount: 100,
        amountIncludesGst: true,
        revenueAccount: A.REV_OTHER,
      }),
    ).toThrow(/gstRateBp/);
    expect(() =>
      income({
        date: "2026-10-05",
        memo: "x",
        amount: 0,
        amountIncludesGst: true,
        gstRegistered: false,
        revenueAccount: A.REV_OTHER,
      }),
    ).toThrow(/greater than zero/);
    expect(() =>
      income({
        date: "2026-10-05",
        memo: "x",
        amount: 100,
        amountIncludesGst: true,
        gstRegistered: false,
        revenueAccount: "4999",
      }),
    ).toThrow(LedgerError);
  });
});

describe("expense", () => {
  const base = {
    date: "2026-10-15",
    memo: "Tool",
    amount: rs("5900"),
    amountIncludesGst: true,
    gstRateBp: 1800,
    supply: "inter" as const,
    expenseAccount: A.EXP_SOFTWARE,
  };
  it("claims input credit and pays from bank", () => {
    const e = expense({ ...base, claimInputCredit: true, paidBy: { kind: "business" } });
    expectBalanced(e);
    expect(e.lines).toEqual([
      { accountCode: A.EXP_SOFTWARE, debit: 500_000, credit: 0, gstRateBp: 1800 },
      { accountCode: A.INPUT_IGST, debit: 90_000, credit: 0, gstRateBp: 1800 },
      { accountCode: A.BANK, debit: 0, credit: 590_000 },
    ]);
  });
  it("expenses the full amount when no credit is claimed", () => {
    const e = expense({ ...base, claimInputCredit: false, paidBy: { kind: "business" } });
    expectBalanced(e);
    expect(line(e, A.EXP_SOFTWARE)[0]?.debit).toBe(590_000);
    expect(line(e, A.INPUT_IGST)).toHaveLength(0);
  });
  it("credits reimbursements payable with the member when a partner paid", () => {
    const e = expense({
      ...base,
      claimInputCredit: true,
      paidBy: { kind: "member", memberId: "m1" },
      productId: "p1",
    });
    expectBalanced(e);
    expect(line(e, A.BANK)).toHaveLength(0);
    expect(line(e, A.REIMBURSEMENTS_PAYABLE)).toEqual([
      { accountCode: A.REIMBURSEMENTS_PAYABLE, debit: 0, credit: 590_000, memberId: "m1" },
    ]);
    expect(line(e, A.EXP_SOFTWARE)[0]?.productId).toBe("p1");
  });
  it("can pay from another account and split intra-state ITC", () => {
    const e = expense({
      ...base,
      supply: "intra",
      claimInputCredit: true,
      paidBy: { kind: "business", account: A.CASH },
    });
    expectBalanced(e);
    expect(line(e, A.CASH)[0]?.credit).toBe(590_000);
    expect(line(e, A.INPUT_CGST)[0]?.debit).toBe(45_000);
    expect(line(e, A.INPUT_SGST)[0]?.debit).toBe(45_000);
  });
  it("has no GST lines when not registered, even if ITC is requested", () => {
    const e = expense({
      date: "2026-10-15",
      memo: "x",
      amount: 59_000,
      amountIncludesGst: true,
      gstRegistered: false,
      claimInputCredit: true,
      expenseAccount: A.EXP_SOFTWARE,
      paidBy: { kind: "business" },
    });
    expect(e.lines).toEqual([
      { accountCode: A.EXP_SOFTWARE, debit: 59_000, credit: 0 },
      { accountCode: A.BANK, debit: 0, credit: 59_000 },
    ]);
  });
  it("handles an exclusive amount", () => {
    const e = expense({
      ...base,
      amount: rs("5000"),
      amountIncludesGst: false,
      claimInputCredit: true,
      paidBy: { kind: "business" },
    });
    expect(line(e, A.BANK)[0]?.credit).toBe(590_000);
    expectBalanced(e);
  });
});

describe("partner money", () => {
  it("builds capital, drawing and reimbursement entries", () => {
    const cap = capitalIn({ date: "2026-04-01", memberId: "m1", amount: rs("100000") });
    expectBalanced(cap);
    expect(cap.lines).toEqual([
      { accountCode: A.BANK, debit: 10_000_000, credit: 0 },
      { accountCode: A.PARTNER_CAPITAL, debit: 0, credit: 10_000_000, memberId: "m1" },
    ]);
    const draw = drawing({ date: "2026-05-01", memberId: "m2", amount: 500_000 });
    expectBalanced(draw);
    expect(line(draw, A.PARTNER_DRAWINGS)[0]).toMatchObject({ debit: 500_000, memberId: "m2" });
    const re = reimburse({
      date: "2026-05-02",
      memberId: "m1",
      amount: 25_000,
      fromAccount: A.CASH,
    });
    expectBalanced(re);
    expect(line(re, A.REIMBURSEMENTS_PAYABLE)[0]).toMatchObject({ debit: 25_000, memberId: "m1" });
    expect(line(re, A.CASH)[0]?.credit).toBe(25_000);
    expect(() => capitalIn({ date: "2026-04-01", memberId: "m1", amount: -5 })).toThrow();
  });
});

describe("razorpay", () => {
  const pay = {
    date: "2026-11-25",
    paymentId: "pay_1",
    gross: rs("1180"),
    fee: rs("23.60"),
    feeTax: rs("4.25"),
    gstRateBp: 1800,
    supply: "inter" as const,
    revenueAccount: A.REV_COURSES,
    productId: "p1",
  };
  it("books a payment: gross 1,180, fee 23.60, fee tax 4.25", () => {
    const e = razorpayPayment(pay);
    expectBalanced(e);
    expect(e.source).toBe("razorpay");
    expect(e.externalRef).toBe("razorpay:payment:pay_1");
    expect(line(e, A.RAZORPAY_CLEARING)[0]?.debit).toBe(115_215);
    expect(line(e, A.EXP_GATEWAY_FEES)[0]?.debit).toBe(2_360);
    expect(line(e, A.INPUT_IGST)[0]?.debit).toBe(425);
    expect(line(e, A.REV_COURSES)[0]).toMatchObject({ credit: 100_000, productId: "p1" });
    expect(line(e, A.OUTPUT_IGST)[0]?.credit).toBe(18_000);
  });
  it("splits intra-state output tax", () => {
    const e = razorpayPayment({ ...pay, supply: "intra" });
    expectBalanced(e);
    expect(line(e, A.OUTPUT_CGST)[0]?.credit).toBe(9_000);
    expect(line(e, A.OUTPUT_SGST)[0]?.credit).toBe(9_000);
  });
  it("expenses fee tax and charges no GST when unregistered", () => {
    const e = razorpayPayment({ ...pay, gstRegistered: false });
    expectBalanced(e);
    expect(line(e, A.EXP_GATEWAY_FEES)[0]?.debit).toBe(2_785);
    expect(line(e, A.REV_COURSES)[0]?.credit).toBe(118_000);
    expect(e.lines).toHaveLength(3);
  });
  it("skips the fee lines when Razorpay charged nothing and rejects impossible fees", () => {
    const e = razorpayPayment({ ...pay, fee: 0, feeTax: 0 });
    expect(e.lines.map((l) => l.accountCode)).toEqual([
      A.RAZORPAY_CLEARING,
      A.REV_COURSES,
      A.OUTPUT_IGST,
    ]);
    expectBalanced(e);
    expect(() => razorpayPayment({ ...pay, fee: pay.gross })).toThrow(/exceed/);
    expect(() => razorpayPayment({ ...pay, fee: -1 })).toThrow();
  });
  it("books settlements", () => {
    const e = razorpaySettlement({ date: "2026-11-28", settlementId: "setl_1", amount: 115_215 });
    expectBalanced(e);
    expect(e.externalRef).toBe("razorpay:settlement:setl_1");
    expect(e.lines).toEqual([
      { accountCode: A.BANK, debit: 115_215, credit: 0 },
      { accountCode: A.RAZORPAY_CLEARING, debit: 0, credit: 115_215 },
    ]);
  });
  it("books refunds as the reverse of the sale", () => {
    const e = razorpayRefund({
      date: "2026-12-01",
      refundId: "rfnd_1",
      amount: rs("1180"),
      gstRateBp: 1800,
      supply: "inter",
      revenueAccount: A.REV_COURSES,
      productId: "p1",
    });
    expectBalanced(e);
    expect(e.externalRef).toBe("razorpay:refund:rfnd_1");
    expect(line(e, A.REV_COURSES)[0]).toMatchObject({ debit: 100_000, credit: 0 });
    expect(line(e, A.OUTPUT_IGST)[0]).toMatchObject({ debit: 18_000 });
    expect(line(e, A.RAZORPAY_CLEARING)[0]).toMatchObject({ credit: 118_000 });
  });
});

describe("validateEntry / assertBalanced", () => {
  const good = (): EntryDraft => ({
    date: "2026-10-01",
    memo: "m",
    source: "manual",
    lines: [
      { accountCode: A.BANK, debit: 100, credit: 0 },
      { accountCode: A.REV_OTHER, debit: 0, credit: 100 },
    ],
  });
  it("accepts a balanced entry", () => {
    expect(() => assertBalanced(good())).not.toThrow();
    expect(validateEntry(good())).toEqual([]);
  });
  it("rejects fewer than two lines", () => {
    const e = good();
    e.lines = [e.lines[0]!];
    expect(() => assertBalanced(e)).toThrow(/at least 2 lines/);
  });
  it("rejects negative amounts", () => {
    const e = good();
    e.lines[0] = { accountCode: A.BANK, debit: -100, credit: 0 };
    expect(() => assertBalanced(e)).toThrow(/non-negative/);
  });
  it("rejects non-integer amounts", () => {
    const e = good();
    e.lines[0] = { accountCode: A.BANK, debit: 100.5, credit: 0 };
    e.lines[1] = { accountCode: A.REV_OTHER, debit: 0, credit: 100.5 };
    expect(() => assertBalanced(e)).toThrow(/whole paise/);
  });
  it("rejects a line with both debit and credit", () => {
    const e = good();
    e.lines[0] = { accountCode: A.BANK, debit: 100, credit: 50 };
    expect(validateEntry(e).join()).toMatch(/both a debit and a credit/);
  });
  it("rejects a line with neither", () => {
    const e = good();
    e.lines.push({ accountCode: A.BANK, debit: 0, credit: 0 });
    expect(validateEntry(e).join()).toMatch(/must have a debit or a credit/);
  });
  it("rejects unequal debits and credits", () => {
    const e = good();
    e.lines[1] = { accountCode: A.REV_OTHER, debit: 0, credit: 99 };
    expect(validateEntry(e).join()).toMatch(/do not equal/);
  });
  it("rejects unknown account codes, checking the supplied chart", () => {
    const e = good();
    e.lines[1] = { accountCode: "4999", debit: 0, credit: 100 };
    expect(validateEntry(e).join()).toMatch(/unknown account code "4999"/);
    const custom = [
      ...INDIA_DEFAULT_ACCOUNTS,
      { code: "4999", name: "Custom", type: "income" as const, group: "Other income" },
    ];
    expect(validateEntry(e, custom)).toEqual([]);
  });
  it("rejects invalid dates", () => {
    expect(validateEntry({ ...good(), date: "2026-02-30" }).join()).toMatch(/invalid date/);
  });
  it("throws a LedgerError carrying every problem", () => {
    const e = good();
    e.lines = [{ accountCode: "x", debit: 1, credit: 0 }];
    try {
      assertBalanced(e);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerError);
      expect((err as LedgerError).errors.length).toBeGreaterThanOrEqual(2);
    }
  });
});
