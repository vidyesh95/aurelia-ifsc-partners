import { recordExpense, recordIncome } from "./services/entries";
import { describe, expect, it } from "vite-plus/test";
import { exportMonthCsv, isMonthKey, MAX_EXPORT_ENTRIES } from "./ledger-export";
import { LEDGER_CSV_HEADER } from "./csv-export";
import { setup } from "./test-helpers";

describe("isMonthKey", () => {
  it("accepts YYYY-MM only", () => {
    expect(isMonthKey("2026-11")).toBe(true);
    for (const bad of ["2026-13", "2026-00", "2026-1", "2026", "2026-11-01", "", null, undefined]) {
      expect(isMonthKey(bad as string | null), String(bad)).toBe(false);
    }
  });
});

describe("exportMonthCsv", () => {
  it("returns only that month, oldest first, with BOM + header", async () => {
    const { ctx } = await setup();
    const exp = (date: string, memo: string) =>
      recordExpense(ctx, { date, memo, amountRupees: "10", expenseAccount: "5100" });
    await exp("2026-10-31", "October");
    await exp("2026-11-20", "Late November");
    await exp("2026-11-02", "Early November");
    await exp("2026-12-01", "December");
    const csv = await exportMonthCsv(ctx.db, "2026-11");
    expect(csv.startsWith(`﻿${LEDGER_CSV_HEADER}`)).toBe(true);
    expect(csv).toContain("Early November");
    expect(csv).toContain("Late November");
    expect(csv).not.toContain("October");
    expect(csv).not.toContain("December");
    expect(csv.indexOf("Early November")).toBeLessThan(csv.indexOf("Late November"));
    // Two lines per entry (debit + credit) plus the header.
    expect(csv.trim().split("\r\n")).toHaveLength(1 + 2 * 2);
  });

  it("neutralises spreadsheet formulas in memos", async () => {
    const { ctx } = await setup();
    await recordIncome(ctx, {
      date: "2026-11-02",
      memo: '=HYPERLINK("http://evil")',
      amountRupees: "10",
      revenueAccount: "4100",
    });
    const csv = await exportMonthCsv(ctx.db, "2026-11");
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it("is a 400 when the month holds more than the cap, before anything is returned", async () => {
    const { ctx } = await setup();
    for (let i = 0; i < 5; i++) {
      await recordExpense(ctx, {
        date: "2026-11-02",
        memo: `e${i}`,
        amountRupees: "1",
        expenseAccount: "5100",
      });
    }
    await expect(exportMonthCsv(ctx.db, "2026-11", 4)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining("more than 4"),
    });
    await expect(exportMonthCsv(ctx.db, "2026-11", 5)).resolves.toContain("e4");
    expect(MAX_EXPORT_ENTRIES).toBe(1000);
  });

  it("rejects a malformed month and stays within the free-plan query budget", async () => {
    const { ctx, d1 } = await setup();
    await expect(exportMonthCsv(ctx.db, "2026-1")).rejects.toMatchObject({ status: 400 });
    for (let i = 0; i < 120; i++) {
      await recordExpense(ctx, {
        date: "2026-11-02",
        memo: `e${i}`,
        amountRupees: "1",
        expenseAccount: "5100",
      });
    }
    d1.resetQueryCount();
    const csv = await exportMonthCsv(ctx.db, "2026-11");
    expect(csv.trim().split("\r\n")).toHaveLength(1 + 240);
    // 2 queries per page of 100: 120 entries = 2 pages. A full 1,000 month is at most 20.
    expect(d1.queryCount).toBe(4);
  });
});
