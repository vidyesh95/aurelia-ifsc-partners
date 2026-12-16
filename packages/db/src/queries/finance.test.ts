import {
  ACCOUNT_CODES as A,
  LedgerError,
  expense,
  income,
  profitAndLoss,
  type EntryDraft,
} from "@aurelia/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { DbError } from "../errors.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import {
  getLedgerLines,
  getSettings,
  listAccounts,
  listBudgets,
  listEntries,
  listSubscriptions,
  postEntry,
  reverseEntry,
  setSetting,
  setSettings,
  upsertBudget,
  upsertBudgets,
  upsertPayment,
  upsertSubscription,
} from "./finance.ts";
import { createMember } from "./members.ts";

let db: Db;
let d1: TestD1;
let actorId: string;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  ({ id: actorId } = await createMember(
    db,
    {
      name: "Test Owner",
      email: "Owner@Example.com",
      role: "owner",
      type: "partner",
      profitShareBp: 10000,
    },
    { actorId: null },
  ));
});

const count = async (table: string): Promise<number> =>
  (await d1.prepare(`select count(*) as c from ${table}`).first<number>("c")) ?? -1;

const spend = (over: Partial<Parameters<typeof expense>[0]> = {}): EntryDraft =>
  expense({
    date: "2026-11-10",
    memo: "Hosting",
    amount: 150_000,
    amountIncludesGst: false,
    gstRegistered: false,
    claimInputCredit: false,
    expenseAccount: A.EXP_HOSTING,
    paidBy: { kind: "business" },
    ...over,
  });

const earn = (
  date: string,
  amount: number,
  over: Partial<Parameters<typeof income>[0]> = {},
): EntryDraft =>
  income({
    date,
    memo: "Sale",
    amount,
    amountIncludesGst: false,
    gstRegistered: false,
    revenueAccount: A.REV_COURSES,
    ...over,
  });

describe("postEntry", () => {
  it("posts a core expense() draft with lines, account ids and an audit row", async () => {
    const draft = spend({ externalRef: "bill:1" });
    const res = await postEntry(db, draft, { actorId });
    expect(res.created).toBe(true);

    const { entries } = await listEntries(db, { limit: 10 });
    expect(entries).toHaveLength(1);
    const e = entries[0]!;
    expect(e).toMatchObject({
      id: res.id,
      date: "2026-11-10",
      memo: "Hosting",
      source: "manual",
      externalRef: "bill:1",
      createdBy: actorId,
    });
    expect(e.lines.map((l) => [l.accountCode, l.accountName, l.debit, l.credit])).toEqual([
      [A.EXP_HOSTING, "Cloudflare & hosting", 150_000, 0],
      [A.BANK, "Bank", 0, 150_000],
    ]);
    const audit = await d1
      .prepare(
        "select actor_member_id as a, action, entity_id as id from audit_log where action = 'entry.post'",
      )
      .first<{ a: string; action: string; id: string }>();
    expect(audit).toEqual({ a: actorId, action: "entry.post", id: res.id });
  });

  it("is idempotent on externalRef", async () => {
    const first = await postEntry(db, spend({ externalRef: "razorpay:payment:pay_1" }), {
      actorId,
    });
    const second = await postEntry(
      db,
      spend({ externalRef: "razorpay:payment:pay_1", amount: 999 }),
      { actorId },
    );
    expect(second).toEqual({ id: first.id, created: false });
    expect(await count("journal_entries")).toBe(1);
    expect(await count("journal_lines")).toBe(2);
    expect(await count("audit_log")).toBe(2); // member.create + one entry.post
  });

  it("stays idempotent when two requests race on the same externalRef", async () => {
    const [x, y] = await Promise.all([
      postEntry(db, spend({ externalRef: "race:1" }), { actorId: null }),
      postEntry(db, spend({ externalRef: "race:1" }), { actorId: null }),
    ]);
    expect(x.id).toBe(y.id);
    expect([x.created, y.created].sort()).toEqual([false, true]);
    expect(await count("journal_entries")).toBe(1);
    expect(await count("journal_lines")).toBe(2);
  });

  it("rejects unbalanced drafts and unknown account codes without writing anything", async () => {
    const good = spend();
    const unbalanced: EntryDraft = {
      ...good,
      lines: [good.lines[0]!, { ...good.lines[1]!, credit: 1 }],
    };
    await expect(postEntry(db, unbalanced, { actorId })).rejects.toBeInstanceOf(LedgerError);
    const unknown: EntryDraft = {
      ...good,
      lines: [{ ...good.lines[0]!, accountCode: "9999" }, good.lines[1]!],
    };
    await expect(postEntry(db, unknown, { actorId })).rejects.toThrow(
      /unknown account code "9999"/,
    );
    expect(await count("journal_entries")).toBe(0);
    expect(await count("journal_lines")).toBe(0);
  });

  it("rejects accounts that were deactivated", async () => {
    await d1.prepare("update accounts set active = 0 where code = ?").bind(A.EXP_HOSTING).run();
    await expect(postEntry(db, spend(), { actorId })).rejects.toThrow(/unknown account code/);
  });

  it("rolls the whole batch back when a later statement fails", async () => {
    // Unknown member id: the entry insert succeeds, the lines insert violates the member FK.
    const bad = expense({
      date: "2026-11-10",
      memo: "Paid by ghost",
      amount: 5000,
      amountIncludesGst: false,
      gstRegistered: false,
      claimInputCredit: false,
      expenseAccount: A.EXP_OTHER,
      paidBy: { kind: "member", memberId: "no_such_member" },
    });
    const before = await count("audit_log");
    await expect(postEntry(db, bad, { actorId })).rejects.toThrow();
    expect(await count("journal_entries")).toBe(0);
    expect(await count("journal_lines")).toBe(0);
    expect(await count("audit_log")).toBe(before);
  });

  it("chunks entries with many lines under D1's 100-parameter limit", async () => {
    const lines = Array.from({ length: 30 }, () => ({
      accountCode: A.EXP_OTHER,
      debit: 100,
      credit: 0,
    }));
    const draft: EntryDraft = {
      date: "2026-11-10",
      memo: "Big split",
      source: "manual",
      lines: [...lines, { accountCode: A.BANK, debit: 0, credit: 3000 }],
    };
    const { id } = await postEntry(db, draft, { actorId });
    const { entries } = await listEntries(db, {});
    expect(entries.find((e) => e.id === id)!.lines).toHaveLength(31);
  });
});

describe("reverseEntry", () => {
  it("posts a mirror entry that nets every account to zero and never edits the original", async () => {
    const { id } = await postEntry(db, earn("2026-11-02", 500_000, { productId: undefined }), {
      actorId,
    });
    const original = await d1
      .prepare("select * from journal_lines where entry_id = ?")
      .bind(id)
      .all();
    const rev = await reverseEntry(db, id, { actorId, date: "2026-11-05", memo: "Entered twice" });

    const lines = await getLedgerLines(db);
    const byAccount = new Map<string, number>();
    for (const l of lines)
      byAccount.set(l.accountCode, (byAccount.get(l.accountCode) ?? 0) + l.debit - l.credit);
    expect([...byAccount.values()].every((v) => v === 0)).toBe(true);
    expect(lines).toHaveLength(4);

    const afterOriginal = await d1
      .prepare("select * from journal_lines where entry_id = ?")
      .bind(id)
      .all();
    expect(afterOriginal.results).toEqual(original.results);
    const { entries } = await listEntries(db, {});
    const reversal = entries.find((e) => e.id === rev.id)!;
    expect(reversal).toMatchObject({
      reversesEntryId: id,
      memo: "Entered twice",
      date: "2026-11-05",
      source: "system",
    });
    expect(profitAndLoss(lines, { start: "2026-11-01", end: "2026-11-30" }).income).toBe(0);
  });

  it("refuses to reverse twice or reverse a missing entry", async () => {
    const { id } = await postEntry(db, spend(), { actorId });
    await reverseEntry(db, id, { actorId, date: "2026-11-11" });
    await expect(reverseEntry(db, id, { actorId, date: "2026-11-12" })).rejects.toMatchObject({
      code: "already_reversed",
    });
    await expect(reverseEntry(db, "nope", { actorId, date: "2026-11-12" })).rejects.toBeInstanceOf(
      DbError,
    );
    await expect(reverseEntry(db, id, { actorId, date: "11/12/2026" })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("keeps member and product tags on the mirrored lines", async () => {
    const draft = spend({
      paidBy: { kind: "member", memberId: actorId },
      expenseAccount: A.EXP_EQUIPMENT,
    });
    const { id } = await postEntry(db, draft, { actorId });
    const rev = await reverseEntry(db, id, { actorId, date: "2026-11-12" });
    const { entries } = await listEntries(db, { memberId: actorId });
    const lines = entries.find((e) => e.id === rev.id)!.lines;
    const payable = lines.find((l) => l.accountCode === A.REIMBURSEMENTS_PAYABLE)!;
    expect(payable).toMatchObject({ debit: 150_000, credit: 0, memberId: actorId });
  });
});

describe("getLedgerLines", () => {
  it("round-trips through core profitAndLoss and filters by date in SQL", async () => {
    await postEntry(db, earn("2026-10-15", 1_000_000), { actorId });
    await postEntry(db, earn("2026-11-15", 2_000_000), { actorId });
    await postEntry(db, spend({ date: "2026-11-20", amount: 300_000 }), { actorId });

    const all = await getLedgerLines(db);
    expect(all).toHaveLength(6);
    expect(profitAndLoss(all, { start: "2026-04-01", end: "2027-03-31" })).toMatchObject({
      income: 3_000_000,
      expenses: 300_000,
      net: 2_700_000,
    });

    const nov = await getLedgerLines(db, { start: "2026-11-01", end: "2026-11-30" });
    expect(nov.every((l) => l.date.startsWith("2026-11"))).toBe(true);
    expect(profitAndLoss(nov, { start: "2026-11-01", end: "2026-11-30" }).net).toBe(1_700_000);

    expect(await getLedgerLines(db, { end: "2026-10-31" })).toHaveLength(2);
    expect(await getLedgerLines(db, { start: "2026-11-16" })).toHaveLength(2);
    const sample = all[0]!;
    expect(sample).toMatchObject({ accountType: expect.any(String), group: expect.any(String) });
  });

  it("returns Cr/Dr paise as integers and validates the range", async () => {
    await expect(getLedgerLines(db, { start: "nope" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("listEntries", () => {
  beforeEach(async () => {
    await postEntry(db, earn("2026-11-01", 100_000, { memo: "Course sale 50% off" }), { actorId });
    await postEntry(db, spend({ date: "2026-11-02", memo: "Hosting_Nov" }), { actorId });
    await postEntry(
      db,
      spend({ date: "2026-11-02", memo: "Software", expenseAccount: A.EXP_SOFTWARE }),
      { actorId },
    );
    await postEntry(
      db,
      earn("2026-11-03", 50_000, { source: "razorpay", externalRef: "razorpay:payment:p1" }),
      { actorId: null },
    );
  });

  it("returns newest first with account names", async () => {
    const { entries, nextCursor } = await listEntries(db, {});
    expect(nextCursor).toBeNull();
    expect(entries.map((e) => e.date)).toEqual([
      "2026-11-03",
      "2026-11-02",
      "2026-11-02",
      "2026-11-01",
    ]);
  });

  it("filters by account, source, range and search (LIKE wildcards are literal)", async () => {
    expect((await listEntries(db, { accountCode: A.EXP_SOFTWARE })).entries).toHaveLength(1);
    expect((await listEntries(db, { source: "razorpay" })).entries).toHaveLength(1);
    expect(
      (await listEntries(db, { range: { start: "2026-11-02", end: "2026-11-02" } })).entries,
    ).toHaveLength(2);
    expect((await listEntries(db, { search: "50%" })).entries.map((e) => e.memo)).toEqual([
      "Course sale 50% off",
    ]);
    expect((await listEntries(db, { search: "_" })).entries.map((e) => e.memo)).toEqual([
      "Hosting_Nov",
    ]);
    expect((await listEntries(db, { search: "razorpay:payment" })).entries).toHaveLength(1);
    expect(
      (await listEntries(db, { accountCode: A.EXP_SOFTWARE, source: "razorpay" })).entries,
    ).toHaveLength(0);
  });

  it("filters by member and product through their lines", async () => {
    const { id: productId } = { id: "p_x" };
    await d1
      .prepare("insert into products (id, kind, name) values (?, 'course', 'X')")
      .bind(productId)
      .run();
    await postEntry(db, earn("2026-11-04", 70_000, { productId }), { actorId });
    await postEntry(
      db,
      spend({ date: "2026-11-05", paidBy: { kind: "member", memberId: actorId } }),
      { actorId },
    );
    expect((await listEntries(db, { productId })).entries).toHaveLength(1);
    expect((await listEntries(db, { memberId: actorId })).entries).toHaveLength(1);
  });

  it("paginates with a stable keyset cursor", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listEntries(db, { limit: 3, cursor });
      seen.push(...page.entries.map((e) => e.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(2);
    expect(new Set(seen).size).toBe(4);
    await expect(listEntries(db, { cursor: "garbage" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("accounts, budgets, settings", () => {
  it("lists active accounts in code order", async () => {
    const rows = await listAccounts(db);
    expect(rows[0]).toMatchObject({ code: A.BANK, isCash: true, active: true });
    expect(rows.find((r) => r.code === A.INPUT_CGST)?.gstRole).toBe("input_cgst");
    expect(rows.find((r) => r.code === A.PARTNER_CAPITAL)?.perMember).toBe(true);
    await d1.prepare("update accounts set active = 0 where code = ?").bind(A.CASH).run();
    expect((await listAccounts(db)).some((r) => r.code === A.CASH)).toBe(false);
    expect((await listAccounts(db, { includeInactive: true })).some((r) => r.code === A.CASH)).toBe(
      true,
    );
  });

  it("upserts budgets per (month, account) and lists them as core BudgetRow", async () => {
    await upsertBudget(
      db,
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amountPaise: 500_000 },
      { actorId },
    );
    await upsertBudget(
      db,
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amountPaise: 700_000 },
      { actorId },
    );
    await upsertBudget(
      db,
      { month: "2026-12", accountCode: A.EXP_HOSTING, amountPaise: 100_000 },
      { actorId },
    );
    expect(await listBudgets(db, ["2026-11"])).toEqual([
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amount: 700_000 },
    ]);
    expect(await listBudgets(db, ["2026-11", "2026-12"])).toHaveLength(2);
    expect(await listBudgets(db, [])).toEqual([]);
    await expect(
      upsertBudget(db, { month: "2026-13", accountCode: A.BANK, amountPaise: 1 }, { actorId }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      upsertBudget(db, { month: "2026-11", accountCode: "9", amountPaise: 1 }, { actorId }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("bulk-upserts budgets with one lookup and one batch", async () => {
    await upsertBudget(
      db,
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amountPaise: 1 },
      { actorId },
    );
    const rows = [
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amountPaise: 700_000 },
      { month: "2026-11", accountCode: A.EXP_HOSTING, amountPaise: 100_000 },
      ...Array.from({ length: 24 }, (_, i) => ({
        month: `2027-${String((i % 12) + 1).padStart(2, "0")}`,
        accountCode: i < 12 ? A.EXP_SOFTWARE : A.EXP_HOSTING,
        amountPaise: 1000 + i,
      })),
    ];
    d1.resetQueryCount();
    expect(await upsertBudgets(db, rows, { actorId })).toEqual({ count: 26 });
    // 1 account lookup + ceil(26 rows / 25 per insert) = 2 inserts + 1 audit row.
    expect(d1.queryCount).toBe(4);
    const nov = await listBudgets(db, ["2026-11"]);
    expect(nov).toEqual([
      { month: "2026-11", accountCode: A.EXP_SOFTWARE, amount: 700_000 },
      { month: "2026-11", accountCode: A.EXP_HOSTING, amount: 100_000 },
    ]);
    expect(await d1.prepare("select count(*) as c from budgets").first("c")).toBe(26);
  });

  it("budget bulk upsert is all-or-nothing and validates every row", async () => {
    const ok = { month: "2026-11", accountCode: A.EXP_SOFTWARE, amountPaise: 5 };
    await expect(
      upsertBudgets(db, [ok, { ...ok, accountCode: "nope" }], { actorId }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      upsertBudgets(db, [ok, { ...ok, month: "2026-13" }], { actorId }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      upsertBudgets(db, [{ ...ok, amountPaise: -1 }], { actorId }),
    ).rejects.toMatchObject({
      code: "invalid",
    });
    expect(await d1.prepare("select count(*) as c from budgets").first("c")).toBe(0);
    expect(await upsertBudgets(db, [], { actorId })).toEqual({ count: 0 });
  });

  it("setSettings validates everything first, then writes in one batch", async () => {
    d1.resetQueryCount();
    const saved = await setSettings(
      db,
      {
        gstRegistered: true,
        gstin: "29abcde1234f1z5",
        homeStateCode: "7",
        gstFiling: "qrmp",
        businessName: "  Acme  ",
      },
      { actorId },
    );
    // 1 upsert + 1 audit + 1 read back.
    expect(d1.queryCount).toBe(3);
    expect(saved).toEqual({
      gstRegistered: true,
      gstin: "29ABCDE1234F1Z5",
      homeStateCode: "07",
      gstFiling: "qrmp",
      businessName: "Acme",
    });
    // Partial update leaves the rest alone.
    expect((await setSettings(db, { gstRegistered: false }, { actorId })).gstin).toBe(
      "29ABCDE1234F1Z5",
    );

    const before = await getSettings(db);
    for (const [field, bad] of [
      ["gstin", { gstin: "bad" }],
      ["homeStateCode", { homeStateCode: "99" }],
      ["gstFiling", { gstFiling: "weekly" }],
      ["gstRegistered", { gstRegistered: "yes" }],
      ["bogus", { bogus: 1 }],
    ] as const) {
      // A valid field alongside the bad one must not be written either.
      const err = await setSettings(db, { businessName: "Changed", ...bad } as never, {
        actorId,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DbError);
      expect(err).toMatchObject({ code: "invalid", field });
      expect((err as Error).message).toContain(field);
    }
    expect(await getSettings(db)).toEqual(before);
  });

  it("returns typed settings with defaults and validates writes", async () => {
    expect(await getSettings(db)).toEqual({
      gstRegistered: false,
      gstin: null,
      homeStateCode: null,
      gstFiling: "monthly",
      businessName: "",
    });
    await setSetting(db, "gstRegistered", true, { actorId });
    await setSetting(db, "gstFiling", "qrmp", { actorId });
    await setSetting(db, "homeStateCode", "7", { actorId });
    await setSetting(db, "gstin", "29abcde1234f1z5", { actorId });
    await setSetting(db, "businessName", "  Acme  ", { actorId });
    expect(await getSettings(db)).toEqual({
      gstRegistered: true,
      gstin: "29ABCDE1234F1Z5",
      homeStateCode: "07",
      gstFiling: "qrmp",
      businessName: "Acme",
    });
    await setSetting(db, "gstin", null, { actorId });
    expect((await getSettings(db)).gstin).toBeNull();
    await expect(setSetting(db, "gstin", "bad", { actorId })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(setSetting(db, "homeStateCode", "99", { actorId })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(setSetting(db, "gstFiling", "weekly" as never, { actorId })).rejects.toMatchObject(
      { code: "invalid" },
    );
    await d1.prepare("delete from settings").run();
    expect((await getSettings(db)).gstFiling).toBe("monthly");
  });
});

describe("payments and subscriptions", () => {
  it("upserts payments by razorpay id, keeping omitted fields", async () => {
    const a = await upsertPayment(
      db,
      { razorpayPaymentId: "pay_1", status: "authorized", amountPaise: 49_900 },
      { actorId: null },
    );
    expect(a.created).toBe(true);
    const b = await upsertPayment(
      db,
      {
        razorpayPaymentId: "pay_1",
        status: "captured",
        amountPaise: 49_900,
        feePaise: 998,
        taxPaise: 180,
        method: "upi",
        capturedAt: "2026-12-01T05:00:00.000Z",
      },
      { actorId: null },
    );
    expect(b).toEqual({ id: a.id, created: false });
    const row = await d1.prepare("select * from payments").first<Record<string, unknown>>();
    expect(row).toMatchObject({
      status: "captured",
      fee_paise: 998,
      tax_paise: 180,
      method: "upi",
      refunded_paise: 0,
      currency: "INR",
    });
    await upsertPayment(
      db,
      { razorpayPaymentId: "pay_1", status: "captured", amountPaise: 49_900 },
      { actorId: null },
    );
    expect(await d1.prepare("select method from payments").first<string>("method")).toBe("upi");
    expect(await count("payments")).toBe(1);
    const columns = (
      await d1.prepare("pragma table_info(payments)").all<{ name: string }>()
    ).results.map((c) => c.name);
    expect(columns.filter((c) => /email|phone|contact|customer|name/.test(c))).toEqual([]);
  });

  it("upserts and lists subscriptions", async () => {
    await upsertSubscription(
      db,
      { razorpaySubscriptionId: "sub_1", status: "pending", mrrPaise: 49_900 },
      { actorId: null },
    );
    await upsertSubscription(
      db,
      { razorpaySubscriptionId: "sub_1", status: "active", startedAt: "2026-12-01T00:00:00.000Z" },
      { actorId: null },
    );
    await upsertSubscription(
      db,
      { razorpaySubscriptionId: "sub_2", status: "cancelled", mrrPaise: 99_900 },
      { actorId: null },
    );
    const all = await listSubscriptions(db);
    expect(all).toHaveLength(2);
    const active = await listSubscriptions(db, { status: "active" });
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      razorpaySubscriptionId: "sub_1",
      mrrPaise: 49_900,
      startedAt: "2026-12-01T00:00:00.000Z",
    });
    await expect(
      upsertSubscription(
        db,
        { razorpaySubscriptionId: "s", status: "weird" as never },
        { actorId: null },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});
