import { todayIST } from "@aurelia/core";
import { getLedgerLines, schema } from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import { AuthError } from "../auth-core";
import { ServiceError, toErrorResult } from "../errors";
import { setup } from "../test-helpers";
import {
  recordCapitalIn,
  recordDrawing,
  recordExpense,
  recordIncome,
  recordReimbursement,
  reverseLedgerEntry,
} from "./entries";

const sumBy = (
  lines: Array<{ accountCode: string; debit: number; credit: number }>,
  code: string,
) => lines.filter((l) => l.accountCode === code).reduce((a, l) => a + l.debit - l.credit, 0);

describe("recordExpense", () => {
  it("books Rs 11,800 at 18% GST inclusive as 10,000 + 900 CGST + 900 SGST input credit", async () => {
    const { db, ctx } = await setup({ gst: true });
    const r = await recordExpense(ctx, {
      date: "2026-11-10",
      amountRupees: "11800",
      gstRateBp: 1800,
      amountIncludesGst: true,
      expenseAccount: "5100",
      memo: "Software",
      supply: "intra",
      claimInputCredit: true,
    });
    expect(r.created).toBe(true);
    const lines = await getLedgerLines(db);
    expect(sumBy(lines, "5100")).toBe(1_000_000);
    const input = lines.filter(
      (l) => l.group.toLowerCase().includes("gst") || l.accountCode.startsWith("15"),
    );
    expect(input.reduce((a, l) => a + l.debit, 0)).toBe(180_000);
    expect(lines.reduce((a, l) => a + l.debit, 0)).toBe(lines.reduce((a, l) => a + l.credit, 0));
    expect(lines.reduce((a, l) => a + l.debit, 0)).toBe(1_180_000);
  });

  it("books without GST lines when the business is not GST registered", async () => {
    const { db, ctx } = await setup();
    await recordExpense(ctx, {
      amountRupees: "500",
      expenseAccount: "5100",
      memo: "Domain",
      date: "2026-11-10",
    });
    const lines = await getLedgerLines(db);
    expect(lines).toHaveLength(2);
    expect(sumBy(lines, "5100")).toBe(50_000);
  });

  it("records spend paid out of pocket against the member (reimbursable)", async () => {
    const { db, ctx, otherId } = await setup();
    await recordExpense(ctx, {
      amountRupees: "1000",
      expenseAccount: "5100",
      memo: "Tool",
      paidBy: otherId,
      date: "2026-11-10",
    });
    const lines = await getLedgerLines(db);
    const owed = lines.find((l) => l.accountCode === "2000");
    expect(owed?.credit).toBe(100_000);
    expect(owed?.memberId).toBe(otherId);
  });

  it("accepts a member email in paidBy", async () => {
    const { db, ctx, otherId } = await setup();
    await recordExpense(ctx, {
      amountRupees: "10",
      expenseAccount: "5100",
      memo: "x",
      paidBy: "partner.b@example.com",
      date: "2026-11-10",
    });
    const lines = await getLedgerLines(db);
    expect(lines.find((l) => l.accountCode === "2000")?.memberId).toBe(otherId);
  });

  it("is idempotent on externalRef", async () => {
    const { ctx } = await setup();
    const body = {
      amountRupees: "10",
      expenseAccount: "5100",
      memo: "x",
      date: "2026-11-10",
      externalRef: "bank:abc",
    };
    const a = await recordExpense(ctx, body);
    const b = await recordExpense(ctx, body);
    expect(a.created).toBe(true);
    expect(b).toEqual({ entryId: a.entryId, created: false });
  });

  it("returns field errors for bad input", async () => {
    const { ctx } = await setup();
    await expect(
      recordExpense(ctx, { amountRupees: "abc", expenseAccount: "5100", memo: "x" }),
    ).rejects.toBeInstanceOf(ServiceError);
    await expect(
      recordExpense(ctx, { amountRupees: "0", expenseAccount: "5100", memo: "x" }),
    ).rejects.toMatchObject({ fieldErrors: { amountRupees: expect.any(Array) } });
    await expect(
      recordExpense(ctx, { amountRupees: "10", expenseAccount: "4100", memo: "x" }),
    ).rejects.toMatchObject({ fieldErrors: { expenseAccount: expect.any(Array) } });
    await expect(
      recordExpense(ctx, {
        amountRupees: "10",
        expenseAccount: "5100",
        memo: "x",
        paidBy: "nobody@example.com",
      }),
    ).rejects.toMatchObject({ fieldErrors: { paidBy: expect.any(Array) } });
    await expect(
      recordExpense(ctx, { amountRupees: "10", expenseAccount: "5100", memo: "" }),
    ).rejects.toThrow();
  });

  it("denies roles below partner", async () => {
    const { ctxFor } = await setup();
    for (const role of ["viewer", "member"] as const) {
      await expect(
        recordExpense(ctxFor(role), { amountRupees: "10", expenseAccount: "5100", memo: "x" }),
      ).rejects.toBeInstanceOf(AuthError);
    }
  });
});

describe("recordIncome", () => {
  it("books income with output GST when registered", async () => {
    const { db, ctx } = await setup({ gst: true });
    await recordIncome(ctx, {
      date: "2026-11-10",
      amountRupees: "11800",
      gstRateBp: 1800,
      amountIncludesGst: true,
      revenueAccount: "4100",
      memo: "Course",
      supply: "inter",
    });
    const lines = await getLedgerLines(db);
    expect(sumBy(lines, "4100")).toBe(-1_000_000);
    expect(lines.reduce((a, l) => a + l.credit, 0)).toBe(1_180_000);
  });
  it("rejects an expense account as revenue account", async () => {
    const { ctx } = await setup();
    await expect(
      recordIncome(ctx, { amountRupees: "10", revenueAccount: "5100", memo: "x" }),
    ).rejects.toBeInstanceOf(ServiceError);
  });
});

describe("capital and reversal", () => {
  it("records capital in and reverses an entry once", async () => {
    const { db, ctx, ownerId } = await setup();
    const cap = await recordCapitalIn(ctx, {
      date: "2026-11-01",
      memberId: ownerId,
      amountRupees: "50000",
    });
    expect(sumBy(await getLedgerLines(db), "1000")).toBe(5_000_000);
    await reverseLedgerEntry(ctx, { entryId: cap.entryId });
    expect(sumBy(await getLedgerLines(db), "1000")).toBe(0);
    await expect(reverseLedgerEntry(ctx, { entryId: cap.entryId })).rejects.toMatchObject({
      code: "already_reversed",
    });
  });
  it("denies reversal below partner", async () => {
    const { ctxFor } = await setup();
    await expect(reverseLedgerEntry(ctxFor("member"), { entryId: "x" })).rejects.toBeInstanceOf(
      AuthError,
    );
  });
});

describe("manual entry idempotency (form nonce)", () => {
  const nonce = "0b1f6c7e-3c1a-4e55-9d0c-a2f4b9d7e111";
  const expense = { amountRupees: "10", expenseAccount: "5100", memo: "x", date: "2026-11-10" };

  it("a double submit with the same nonce posts once, as manual:<nonce>", async () => {
    const { db, ctx } = await setup();
    const a = await recordExpense(ctx, { ...expense, nonce });
    const b = await recordExpense(ctx, { ...expense, nonce });
    expect(a.created).toBe(true);
    expect(b).toEqual({ entryId: a.entryId, created: false });
    const entries = await db.select().from(schema.journalEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.externalRef).toBe(`manual:${nonce}`);
  });

  it("covers income, capital and drawing, and different nonces post separately", async () => {
    const { db, ctx, ownerId } = await setup();
    const income = { amountRupees: "10", revenueAccount: "4100", memo: "y", date: "2026-11-10" };
    const cap = { memberId: ownerId, amountRupees: "100", date: "2026-11-10" };
    for (const post of [
      (n: string) => recordIncome(ctx, { ...income, nonce: n }),
      (n: string) => recordCapitalIn(ctx, { ...cap, nonce: n }),
      (n: string) => recordDrawing(ctx, { ...cap, nonce: n }),
      (n: string) => recordReimbursement(ctx, { ...cap, nonce: n }),
    ]) {
      const n1 = `n-${Math.random().toString(36).slice(2)}-aaaa`;
      const n2 = `n-${Math.random().toString(36).slice(2)}-bbbb`;
      const a = await post(n1);
      expect((await post(n1)).created).toBe(false);
      const c = await post(n2);
      expect(c.created).toBe(true);
      expect(c.entryId).not.toBe(a.entryId);
    }
    expect(await db.select().from(schema.journalEntries)).toHaveLength(8);
  });

  it("an explicit externalRef wins over the nonce, and a malformed nonce is rejected", async () => {
    const { db, ctx } = await setup();
    await recordExpense(ctx, { ...expense, nonce, externalRef: "cli:7" });
    const [entry] = await db.select().from(schema.journalEntries);
    expect(entry!.externalRef).toBe("cli:7");
    const bad = await recordExpense(ctx, { ...expense, nonce: "short" }).catch(toErrorResult);
    expect(bad).toMatchObject({ status: 400, fieldErrors: { nonce: expect.any(Array) } });
  });

  it("entries without a nonce are never deduplicated against each other", async () => {
    const { db, ctx } = await setup();
    await recordExpense(ctx, expense);
    await recordExpense(ctx, expense);
    expect(await db.select().from(schema.journalEntries)).toHaveLength(2);
  });
});

describe("partner drawings and capital by email", () => {
  it("records a drawing as Dr 3100 (member) / Cr bank", async () => {
    const { db, ctx, otherId } = await setup();
    const r = await recordDrawing(ctx, {
      date: "2026-11-05",
      memberEmail: "Partner.B@example.com",
      amountRupees: "2500",
      memo: "Diwali draw",
    });
    expect(r.created).toBe(true);
    const lines = await getLedgerLines(db);
    const dr = lines.find((l) => l.accountCode === "3100")!;
    expect(dr).toMatchObject({ debit: 250_000, memberId: otherId });
    expect(sumBy(lines, "1000")).toBe(-250_000);
  });

  it("takes the cash account and dedupes on externalRef", async () => {
    const { db, ctx, ownerId } = await setup();
    const body = {
      memberEmail: "owner.a@example.com",
      amountRupees: "100",
      fromAccount: "1010",
      externalRef: "cli:draw:1",
      date: "2026-11-05",
    };
    const a = await recordDrawing(ctx, body);
    const b = await recordDrawing(ctx, body);
    expect(b).toEqual({ entryId: a.entryId, created: false });
    expect(sumBy(await getLedgerLines(db), "1010")).toBe(-10_000);
    expect((await getLedgerLines(db)).find((l) => l.accountCode === "3100")?.memberId).toBe(
      ownerId,
    );
  });

  it("capital by memberEmail with a deposit account", async () => {
    const { db, ctx, otherId } = await setup();
    await recordCapitalIn(ctx, {
      memberEmail: "partner.b@example.com",
      amountRupees: "1000",
      depositAccount: "1010",
      date: "2026-11-05",
    });
    const lines = await getLedgerLines(db);
    expect(sumBy(lines, "1010")).toBe(100_000);
    expect(lines.find((l) => l.accountCode === "3000")).toMatchObject({ memberId: otherId });
  });

  it("validates member, account, amount and role", async () => {
    const { ctx, ctxFor } = await setup();
    const ok = { memberEmail: "owner.a@example.com", amountRupees: "5" };
    expect(await recordDrawing(ctx, { amountRupees: "5" }).catch(toErrorResult)).toMatchObject({
      status: 400,
      fieldErrors: { memberId: ["Choose a member"] },
    });
    await expect(
      recordDrawing(ctx, { ...ok, memberEmail: "ghost@example.com" }),
    ).rejects.toMatchObject({ fieldErrors: { memberId: expect.any(Array) } });
    await expect(recordDrawing(ctx, { ...ok, memberEmail: "no-at" })).rejects.toBeInstanceOf(
      ServiceError,
    );
    await expect(recordDrawing(ctx, { ...ok, fromAccount: "5100" })).rejects.toMatchObject({
      fieldErrors: { fromAccount: expect.any(Array) },
    });
    await expect(recordDrawing(ctx, { ...ok, amountRupees: "0" })).rejects.toBeInstanceOf(
      ServiceError,
    );
    for (const role of ["viewer", "member"] as const) {
      await expect(recordDrawing(ctxFor(role), ok)).rejects.toBeInstanceOf(AuthError);
      await expect(recordCapitalIn(ctxFor(role), ok)).rejects.toBeInstanceOf(AuthError);
    }
  });
});

describe("reversal date", () => {
  it("defaults to today and can use the original entry date", async () => {
    const { db, ctx, ownerId } = await setup();
    const cap = await recordCapitalIn(ctx, {
      date: "2026-04-10",
      memberId: ownerId,
      amountRupees: "100",
    });
    const today = await reverseLedgerEntry(ctx, { entryId: cap.entryId });
    const cap2 = await recordCapitalIn(ctx, {
      date: "2026-04-11",
      memberId: ownerId,
      amountRupees: "100",
    });
    const original = await reverseLedgerEntry(ctx, {
      entryId: cap2.entryId,
      dateChoice: "original",
    });
    const dates = new Map(
      (await db.select().from(schema.journalEntries)).map((e) => [e.id, e.date] as const),
    );
    expect(dates.get(today.id)).toBe(todayIST());
    expect(dates.get(original.id)).toBe("2026-04-11");
  });

  it("an explicit date wins, a future date and an unknown choice are rejected", async () => {
    const { db, ctx, ownerId } = await setup();
    const cap = await recordCapitalIn(ctx, {
      date: "2026-04-10",
      memberId: ownerId,
      amountRupees: "100",
    });
    await expect(
      reverseLedgerEntry(ctx, { entryId: cap.entryId, date: "2999-01-01" }),
    ).rejects.toBeInstanceOf(ServiceError);
    await expect(
      reverseLedgerEntry(ctx, { entryId: cap.entryId, dateChoice: "yesterday" }),
    ).rejects.toThrow();
    const r = await reverseLedgerEntry(ctx, {
      entryId: cap.entryId,
      date: "2026-05-01",
      dateChoice: "original",
    });
    const [rev] = (await db.select().from(schema.journalEntries)).filter((e) => e.id === r.id);
    expect(rev!.date).toBe("2026-05-01");
  });

  it("reversing a missing entry with 'original' is a 404", async () => {
    const { ctx } = await setup();
    await expect(
      reverseLedgerEntry(ctx, { entryId: "nope", dateChoice: "original" }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
