import { loadDashboard } from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import { previousMonthRow } from "./previous-month";
import { recordExpense, recordIncome } from "./services/entries";
import { setup } from "./test-helpers";

type Ctx = Parameters<typeof recordIncome>[0];

/** Post a whole-rupee income or expense (no GST) on `date`. */
const post = (ctx: Ctx, kind: "income" | "expense", date: string, rupees: number) =>
  kind === "income"
    ? recordIncome(ctx, { date, memo: "i", amountRupees: String(rupees), revenueAccount: "4100" })
    : recordExpense(ctx, { date, memo: "e", amountRupees: String(rupees), expenseAccount: "5100" });

describe("previousMonthRow", () => {
  it("uses the FY's own monthly rows when the previous month is in the same FY", async () => {
    const { db, ctx } = await setup();
    await post(ctx, "income", "2026-10-10", 1000);
    const dash = await loadDashboard(db, "2026-27", "2026-11-15");
    const { month, row } = await previousMonthRow(db, dash.monthly, "2026-11");
    expect(month).toBe("2026-10");
    expect(row).toMatchObject({ income: 100_000 });
  });

  it("for April, reads March of the previous FY instead of finding nothing", async () => {
    const { db, ctx, d1 } = await setup();
    await post(ctx, "income", "2026-03-20", 5000);
    await post(ctx, "expense", "2026-03-25", 1200);
    await post(ctx, "income", "2026-04-02", 10); // April itself must not leak in
    const dash = await loadDashboard(db, "2026-27", "2026-04-15");
    // The FY's own rows start in April, so March is genuinely absent from them.
    expect(dash.monthly.find((m) => m.month === "2026-03")).toBeUndefined();
    d1.resetQueryCount();
    const { month, row } = await previousMonthRow(db, dash.monthly, "2026-04");
    expect(month).toBe("2026-03");
    expect(row).toEqual({ month: "2026-03", income: 500_000, expenses: 120_000, net: 380_000 });
    expect(d1.queryCount).toBe(1);
  });

  it("is an empty month, not a crash, when there was no activity", async () => {
    const { db } = await setup();
    const dash = await loadDashboard(db, "2026-27", "2026-04-15");
    const { row } = await previousMonthRow(db, dash.monthly, "2026-04");
    expect(row).toEqual({ month: "2026-03", income: 0, expenses: 0, net: 0 });
  });
});
