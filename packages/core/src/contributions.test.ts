import { describe, expect, it } from "vite-plus/test";
import { ACCOUNT_CODES as A } from "./accounts.ts";
import {
  memberContributions,
  profitDistribution,
  type MemberContributionsInput,
} from "./contributions.ts";
import { capitalIn, expense, reimburse } from "./ledger.ts";
import { parseRupees as rs, sum } from "./money.ts";
import { ledgerFrom } from "./testing/fixtures.ts";

const lines = ledgerFrom([
  capitalIn({ date: "2026-04-05", memberId: "m1", amount: rs("50000") }),
  capitalIn({ date: "2026-02-01", memberId: "m1", amount: rs("1000") }), // before range
  expense({
    date: "2026-05-10",
    memo: "mic",
    amount: rs("3000"),
    amountIncludesGst: false,
    gstRegistered: false,
    claimInputCredit: false,
    expenseAccount: A.EXP_VIDEO_PRODUCTION,
    paidBy: { kind: "member", memberId: "m2" },
  }),
  reimburse({ date: "2026-06-01", memberId: "m2", amount: rs("1000") }),
  reimburse({ date: "2026-12-01", memberId: "m2", amount: rs("500") }), // after range end
]);

const input: MemberContributionsInput = {
  members: [
    { id: "m1", name: "Asha", profitShareBp: 6000 },
    { id: "m2", name: "Ravi", profitShareBp: 4000 },
  ],
  workLogs: [
    { memberId: "m1", date: "2026-05-01", minutes: 90 },
    { memberId: "m1", date: "2026-05-02", minutes: 30 },
    { memberId: "m2", date: "2026-05-01", minutes: 100 },
    { memberId: "m2", date: "2026-08-01", minutes: 600 }, // out of range
  ],
  tasks: [
    { id: "t1", assigneeId: "m1", status: "done", impact: "revenue", completedAt: "2026-05-03" },
    { id: "t2", assigneeId: "m1", status: "done", impact: "ops", completedAt: "2026-05-04" },
    { id: "t3", assigneeId: "m1", status: "doing", impact: "ops", completedAt: null },
    { id: "t4", assigneeId: "m2", status: "done", impact: "compliance", completedAt: "2026-05-05" },
    { id: "t5", assigneeId: "m2", status: "done", impact: "growth", completedAt: "2026-09-05" }, // out of range
  ],
  content: [
    { id: "c1", kind: "free", publishedAt: "2026-05-02", creatorId: "m1", editorId: "m2" },
    { id: "c2", kind: "premium", publishedAt: "2026-05-20", creatorId: "m2", editorId: null },
    { id: "c3", kind: "free", publishedAt: "2026-05-21", creatorId: "m1", editorId: "m1" },
    { id: "c4", kind: "free", publishedAt: null, creatorId: "m1" },
  ],
  contentRevenue: [
    { contentId: "c1", amount: 10_001 },
    { contentId: "c2", amount: 5_000 },
    { contentId: "c3", amount: 1_000 },
    { contentId: "c1", amount: 99_999, date: "2026-09-01" }, // out of range
    { contentId: "ghost", amount: 1 },
  ],
  lines,
  range: { start: "2026-04-01", end: "2026-06-30" },
};

describe("memberContributions", () => {
  const rows = memberContributions(input);
  const asha = rows.find((r) => r.memberId === "m1")!;
  const ravi = rows.find((r) => r.memberId === "m2")!;

  it("sums hours inside the range", () => {
    expect(asha.hours).toBe(2);
    expect(ravi.hours).toBe(1.67);
  });
  it("counts completed tasks by impact tag", () => {
    expect(asha.tasksDone).toEqual({ revenue: 1, cost: 0, growth: 0, ops: 1, compliance: 0 });
    expect(asha.tasksDoneTotal).toBe(2);
    expect(ravi.tasksDone.compliance).toBe(1);
    expect(ravi.tasksDoneTotal).toBe(1);
  });
  it("counts content shipped once per person", () => {
    expect(asha.contentShipped).toBe(2); // c1, c3 (c4 unpublished)
    expect(ravi.contentShipped).toBe(2); // c1 (editor), c2
  });
  it("splits content revenue 70/30 by default, exactly", () => {
    expect(asha.revenueAttributed).toBe(7_001 + 1_000);
    expect(ravi.revenueAttributed).toBe(3_000 + 5_000);
    expect(sum(rows.map((r) => r.revenueAttributed))).toBe(10_001 + 5_000 + 1_000);
  });
  it("supports a custom split", () => {
    const custom = memberContributions({
      ...input,
      revenueSplit: { creatorBp: 5000, editorBp: 5000 },
    });
    expect(custom.find((r) => r.memberId === "m1")!.revenueAttributed).toBe(5_001 + 1_000);
  });
  it("reads capital and reimbursement figures from the ledger", () => {
    expect(asha.capitalIn).toBe(rs("50000"));
    expect(ravi.expensesPaidPersonally).toBe(rs("3000"));
    expect(ravi.reimbursableOutstanding).toBe(rs("2000")); // 3000 - 1000, December payment is after range end
    expect(asha.reimbursableOutstanding).toBe(0);
  });
  it("passes through the agreed profit share and omits the score by default", () => {
    expect(asha.profitShareBp).toBe(6000);
    expect(asha.weightedScore).toBeUndefined();
  });
  it("adds an informational weighted score when weights are given", () => {
    const scored = memberContributions({
      ...input,
      weights: { hours: 1, tasksDone: 1, contentShipped: 1, revenueAttributed: 1 },
    });
    const total = scored.reduce((acc, r) => acc + (r.weightedScore ?? 0), 0);
    expect(total).toBeCloseTo(100, 0);
    expect(scored.every((r) => r.weightedScore! >= 0 && r.weightedScore! <= 100)).toBe(true);
    const hoursOnly = memberContributions({
      ...input,
      weights: { hours: 1, tasksDone: 0, contentShipped: 0, revenueAttributed: 0 },
    });
    expect(hoursOnly.find((r) => r.memberId === "m1")!.weightedScore).toBe(54.5);
    // the score never changes the profit share
    expect(hoursOnly.map((r) => r.profitShareBp)).toEqual([6000, 4000]);
  });
});

describe("profitDistribution", () => {
  it("allocates by profit share and sums exactly", () => {
    const out = profitDistribution(100_001, [
      { id: "m1", profitShareBp: 6000 },
      { id: "m2", profitShareBp: 4000 },
    ]);
    expect(out).toEqual([
      { memberId: "m1", amount: 60_001 },
      { memberId: "m2", amount: 40_000 },
    ]);
  });
  it("sums exactly across three partners and for losses", () => {
    const shares = [
      { id: "a", profitShareBp: 3333 },
      { id: "b", profitShareBp: 3333 },
      { id: "c", profitShareBp: 3334 },
    ];
    for (const profit of [1, 100, 99_999, 1_234_567, -100, -77_777, 0]) {
      expect(sum(profitDistribution(profit, shares).map((r) => r.amount))).toBe(profit);
    }
  });
  it("rejects shares that do not total 100%", () => {
    expect(() => profitDistribution(100, [{ id: "a", profitShareBp: 5000 }])).toThrow(/10000/);
  });
});
