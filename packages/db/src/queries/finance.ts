import {
  assertBalanced,
  isValidDate,
  normalizeStateCode,
  type AccountDef,
  type EntryDraft,
  type LedgerLine,
} from "@aurelia/core";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  auditStatement,
  chunk,
  rowsPerInsert,
  runBatch,
  type Actor,
  type Statement,
} from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError, isUniqueViolation } from "../errors.ts";
import { newId, nowIso } from "../ids.ts";
import {
  accounts,
  budgets,
  GST_FILING_MODES,
  journalEntries,
  journalLines,
  payments,
  settings,
  subscriptions,
  SUBSCRIPTION_STATUSES,
  type AccountRow,
  type Payment,
  type Subscription,
} from "../schema.ts";
import {
  assertDate,
  assertNonNegativeInt,
  assertRange,
  clampLimit,
  dateBetween,
  likeEscape,
  pickDefined,
  type LedgerRange,
} from "./util.ts";

// ---------------------------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------------------------

export async function listAccounts(
  db: Db,
  opts: { includeInactive?: boolean } = {},
): Promise<AccountRow[]> {
  const q = db.select().from(accounts);
  const rows = await (opts.includeInactive ? q : q.where(eq(accounts.active, true))).orderBy(
    asc(accounts.code),
  );
  return rows;
}

/** DB account row -> core `AccountDef` (for `assertBalanced`, `computeKpis`, reports). */
export function toAccountDef(a: AccountRow): AccountDef {
  return {
    code: a.code,
    name: a.name,
    type: a.type,
    group: a.groupName,
    ...(a.isCash ? { isCash: true } : {}),
    ...(a.gstRole ? { gstRole: a.gstRole } : {}),
    ...(a.perMember ? { perMember: true } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------------------------

export interface PostEntryOptions extends Actor {
  /** R2 object key of the receipt. */
  receiptKey?: string | null;
}

export interface PostEntryResult {
  id: string;
  /** false when an entry with the same `externalRef` already existed (nothing was written). */
  created: boolean;
}

async function findEntryIdByRef(db: Db, externalRef: string): Promise<string | null> {
  const row = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.externalRef, externalRef))
    .get();
  return row?.id ?? null;
}

/**
 * Validate (balanced, known active accounts) and persist an entry and its lines atomically with
 * one `db.batch`. Idempotent on `externalRef`: a repeat returns the original id with
 * `created: false`, including when two requests race (the UNIQUE violation is caught).
 * Throws core `LedgerError` for invalid drafts.
 */
export async function postEntry(
  db: Db,
  draft: EntryDraft,
  opts: PostEntryOptions,
): Promise<PostEntryResult> {
  const active = await db.select().from(accounts).where(eq(accounts.active, true));
  assertBalanced(draft, active.map(toAccountDef));

  const externalRef = draft.externalRef?.trim() || null;
  if (externalRef) {
    const existing = await findEntryIdByRef(db, externalRef);
    if (existing) return { id: existing, created: false };
  }

  const idByCode = new Map(active.map((a) => [a.code, a.id]));
  const entryId = newId();
  const statements: Statement[] = [
    db.insert(journalEntries).values({
      id: entryId,
      date: draft.date,
      memo: draft.memo,
      source: draft.source,
      externalRef,
      counterpartyId: draft.counterpartyId ?? null,
      receiptKey: opts.receiptKey ?? null,
      createdBy: opts.actorId,
    }),
    ...insertLines(
      db,
      entryId,
      draft.date,
      draft.lines.map((l) => ({
        accountId: idByCode.get(l.accountCode)!,
        debit: l.debit,
        credit: l.credit,
        memberId: l.memberId ?? null,
        productId: l.productId ?? null,
        gstRateBp: l.gstRateBp ?? null,
        memo: l.memo ?? null,
      })),
    ),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "entry.post",
      entity: "journal_entry",
      entityId: entryId,
      details: { date: draft.date, source: draft.source, externalRef, lines: draft.lines.length },
    }),
  ];

  try {
    await runBatch(db, statements);
  } catch (err) {
    if (externalRef && isUniqueViolation(err)) {
      const existing = await findEntryIdByRef(db, externalRef);
      if (existing) return { id: existing, created: false };
    }
    throw err;
  }
  return { id: entryId, created: true };
}

interface LineInsert {
  accountId: string;
  debit: number;
  credit: number;
  memberId: string | null;
  productId: string | null;
  gstRateBp: number | null;
  memo: string | null;
}

function insertLines(
  db: Db,
  entryId: string,
  date: string,
  lines: readonly LineInsert[],
): Statement[] {
  return chunk(lines, rowsPerInsert(10)).map((part) =>
    db.insert(journalLines).values(
      part.map((l) => ({
        id: newId(),
        entryId,
        date,
        accountId: l.accountId,
        debitPaise: l.debit,
        creditPaise: l.credit,
        memberId: l.memberId,
        productId: l.productId,
        gstRateBp: l.gstRateBp,
        memo: l.memo,
      })),
    ),
  );
}

export interface ReverseEntryOptions extends Actor {
  /** Date of the reversal entry (YYYY-MM-DD). */
  date: string;
  memo?: string;
}

/**
 * Correct a posted entry by posting its mirror image (debits and credits swapped) with
 * `reversesEntryId` set. Posted lines are never modified. An entry can be reversed once.
 */
export async function reverseEntry(
  db: Db,
  entryId: string,
  opts: ReverseEntryOptions,
): Promise<{ id: string }> {
  assertDate(opts.date, "date");
  const original = await db
    .select()
    .from(journalEntries)
    .where(eq(journalEntries.id, entryId))
    .get();
  if (!original) throw new DbError("not_found", `Entry ${entryId} does not exist`);

  const prior = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.reversesEntryId, entryId))
    .get();
  if (prior) {
    throw new DbError("already_reversed", `Entry ${entryId} was already reversed by ${prior.id}`);
  }

  const lines = await db
    .select()
    .from(journalLines)
    .where(eq(journalLines.entryId, entryId))
    .orderBy(asc(journalLines.id));
  const reversalId = newId();
  const memo = opts.memo?.trim() || `Reversal of: ${original.memo}`;
  const statements: Statement[] = [
    db.insert(journalEntries).values({
      id: reversalId,
      date: opts.date,
      memo,
      source: "system",
      counterpartyId: original.counterpartyId,
      reversesEntryId: entryId,
      createdBy: opts.actorId,
    }),
    ...insertLines(
      db,
      reversalId,
      opts.date,
      lines.map((l) => ({
        accountId: l.accountId,
        debit: l.creditPaise,
        credit: l.debitPaise,
        memberId: l.memberId,
        productId: l.productId,
        gstRateBp: l.gstRateBp,
        memo: l.memo,
      })),
    ),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "entry.reverse",
      entity: "journal_entry",
      entityId: reversalId,
      details: { reverses: entryId, date: opts.date },
    }),
  ];
  try {
    await runBatch(db, statements);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new DbError("already_reversed", `Entry ${entryId} was already reversed`);
    }
    throw err;
  }
  return { id: reversalId };
}

export interface EntryLineView {
  id: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  memberId: string | null;
  productId: string | null;
  gstRateBp: number | null;
  memo: string | null;
}

export interface EntryView {
  id: string;
  date: string;
  memo: string;
  source: (typeof journalEntries.$inferSelect)["source"];
  externalRef: string | null;
  counterpartyId: string | null;
  receiptKey: string | null;
  reversesEntryId: string | null;
  createdBy: string | null;
  createdAt: string;
  lines: EntryLineView[];
}

export interface ListEntriesQuery {
  range?: LedgerRange;
  accountCode?: string;
  memberId?: string;
  productId?: string;
  source?: (typeof journalEntries.$inferSelect)["source"];
  /** Substring match on memo or external reference. */
  search?: string;
  /** 1..100 (default 50). */
  limit?: number;
  /** `nextCursor` of the previous page. */
  cursor?: string | null;
}

export interface ListEntriesResult {
  entries: EntryView[];
  nextCursor: string | null;
}

/** Newest first (date desc, id desc), keyset-paginated. Lines include account names. */
export async function listEntries(db: Db, q: ListEntriesQuery = {}): Promise<ListEntriesResult> {
  assertRange(q.range);
  const limit = clampLimit(q.limit);
  const where: SQL[] = [];
  const dateCond = dateBetween(journalEntries.date, q.range);
  if (dateCond) where.push(dateCond);
  if (q.source) where.push(eq(journalEntries.source, q.source));
  if (q.search?.trim()) {
    const pattern = `%${likeEscape(q.search.trim())}%`;
    where.push(
      or(
        sql`${journalEntries.memo} like ${pattern} escape '\\'`,
        sql`coalesce(${journalEntries.externalRef}, '') like ${pattern} escape '\\'`,
      )!,
    );
  }
  if (q.accountCode || q.memberId || q.productId) {
    const lineConds: SQL[] = [eq(journalLines.entryId, journalEntries.id)];
    if (q.accountCode) {
      lineConds.push(
        inArray(
          journalLines.accountId,
          db.select({ id: accounts.id }).from(accounts).where(eq(accounts.code, q.accountCode)),
        ),
      );
    }
    if (q.memberId) lineConds.push(eq(journalLines.memberId, q.memberId));
    if (q.productId) lineConds.push(eq(journalLines.productId, q.productId));
    where.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(journalLines)
          .where(and(...lineConds)),
      ),
    );
  }
  if (q.cursor) {
    const sep = q.cursor.indexOf("~");
    const cDate = q.cursor.slice(0, sep);
    const cId = q.cursor.slice(sep + 1);
    if (sep < 0 || !isValidDate(cDate)) throw new DbError("invalid", "Invalid cursor");
    where.push(
      or(
        lt(journalEntries.date, cDate),
        and(eq(journalEntries.date, cDate), lt(journalEntries.id, cId)),
      )!,
    );
  }

  const rows = await db
    .select()
    .from(journalEntries)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(journalEntries.date), desc(journalEntries.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? `${last.date}~${last.id}` : null;
  if (page.length === 0) return { entries: [], nextCursor: null };

  const lineRows = await db
    .select({
      id: journalLines.id,
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      memberId: journalLines.memberId,
      productId: journalLines.productId,
      gstRateBp: journalLines.gstRateBp,
      memo: journalLines.memo,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(
      inArray(
        journalLines.entryId,
        page.map((e) => e.id),
      ),
    )
    .orderBy(asc(journalLines.id));

  const byEntry = new Map<string, EntryLineView[]>();
  for (const { entryId, ...line } of lineRows) {
    const list = byEntry.get(entryId) ?? [];
    list.push(line);
    byEntry.set(entryId, list);
  }
  return {
    entries: page.map((e) => ({ ...e, lines: byEntry.get(e.id) ?? [] })),
    nextCursor,
  };
}

export interface LedgerLinesOptions {
  /**
   * Collapse lines in SQL to one row per (date, account, member, product) with summed debit and
   * credit. Every core report/KPI/rule only sums by those keys, so results are identical, but the
   * row count is bounded by days x accounts instead of growing with every sale. Use this in
   * CPU-constrained callers (the daily cron on the Workers free plan). `entryId` is not
   * meaningful on collapsed rows.
   */
  aggregate?: boolean;
}

/** Flattened lines (joined with accounts) for core reports and KPIs. Filtered by date in SQL. */
export async function getLedgerLines(
  db: Db,
  range?: LedgerRange,
  opts: LedgerLinesOptions = {},
): Promise<LedgerLine[]> {
  assertRange(range);
  const cond = dateBetween(journalLines.date, range);
  if (opts.aggregate) {
    const rows = await db
      .select({
        date: journalLines.date,
        accountCode: accounts.code,
        accountType: accounts.type,
        group: accounts.groupName,
        debit: sql<number>`sum(${journalLines.debitPaise})`,
        credit: sql<number>`sum(${journalLines.creditPaise})`,
        memberId: journalLines.memberId,
        productId: journalLines.productId,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(cond)
      .groupBy(
        journalLines.date,
        accounts.code,
        accounts.type,
        accounts.groupName,
        journalLines.memberId,
        journalLines.productId,
      )
      .orderBy(asc(journalLines.date), asc(accounts.code));
    return rows.map((r) => ({
      ...r,
      entryId: "aggregate",
      debit: Number(r.debit),
      credit: Number(r.credit),
    }));
  }
  const rows = await db
    .select({
      entryId: journalLines.entryId,
      date: journalLines.date,
      accountCode: accounts.code,
      accountType: accounts.type,
      group: accounts.groupName,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      memberId: journalLines.memberId,
      productId: journalLines.productId,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(cond)
    .orderBy(asc(journalLines.date), asc(journalLines.id));
  return rows;
}

export interface AccountTotalsOptions {
  range?: LedgerRange;
  /** `month`: one row per (month, account); `total`: one row per account over the whole range. */
  by: "month" | "total";
  /** Also split by the product tag (`productId` on each row, `null` = untagged). */
  productId?: boolean;
  /** Only these account types (e.g. `["income", "expense"]` for P&L). */
  types?: ReadonlyArray<AccountRow["type"]>;
  /** Only accounts that carry a GST role (input/output CGST, SGST, IGST). */
  gstOnly?: boolean;
}

export interface AccountTotalsRow {
  /** `YYYY-MM`; only when `by: "month"`. */
  month?: string;
  accountCode: string;
  accountType: AccountRow["type"];
  group: string;
  debit: number;
  credit: number;
  /** Only when `productId: true`. */
  productId?: string | null;
}

/**
 * Debit and credit totals per account (optionally per month and/or product), summed in SQL.
 * Report pages need nothing finer than this, so the row count is bounded by
 * months x accounts (x products) instead of growing with every journal line.
 */
export async function getAccountTotals(
  db: Db,
  opts: AccountTotalsOptions,
): Promise<AccountTotalsRow[]> {
  assertRange(opts.range);
  const where: SQL[] = [];
  const dateCond = dateBetween(journalLines.date, opts.range);
  if (dateCond) where.push(dateCond);
  if (opts.types) where.push(inArray(accounts.type, [...opts.types]));
  if (opts.gstOnly) where.push(sql`${accounts.gstRole} is not null`);
  const month = sql<string>`substr(${journalLines.date}, 1, 7)`;
  const groupBy: Array<SQL | AnySQLiteColumn> = [accounts.code, accounts.type, accounts.groupName];
  if (opts.by === "month") groupBy.unshift(month);
  if (opts.productId) groupBy.push(journalLines.productId);
  const rows = await db
    .select({
      month,
      accountCode: accounts.code,
      accountType: accounts.type,
      group: accounts.groupName,
      debit: sql<number>`sum(${journalLines.debitPaise})`,
      credit: sql<number>`sum(${journalLines.creditPaise})`,
      productId: journalLines.productId,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(where.length > 0 ? and(...where) : undefined)
    .groupBy(...groupBy)
    .orderBy(...(opts.by === "month" ? [asc(month)] : []), asc(accounts.code));
  return rows.map((r) => ({
    ...(opts.by === "month" ? { month: r.month } : {}),
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: Number(r.debit),
    credit: Number(r.credit),
    ...(opts.productId ? { productId: r.productId } : {}),
  }));
}

/**
 * `getAccountTotals` rows as core `LedgerLine`s (what every core report accepts). Monthly rows
 * are dated the 1st of their month; `total` rows get `fallbackDate`. Valid for reports whose
 * windows are whole months (or the whole range), which is all the report pages use.
 */
export function accountTotalsToLines(
  rows: readonly AccountTotalsRow[],
  fallbackDate: string,
): LedgerLine[] {
  return rows.map((r) => ({
    entryId: "aggregate",
    date: r.month ? `${r.month}-01` : fallbackDate,
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: r.debit,
    credit: r.credit,
    ...(r.productId !== undefined ? { productId: r.productId } : {}),
  }));
}

export interface MemberAccountTotalsRow {
  memberId: string;
  accountCode: string;
  accountType: AccountRow["type"];
  group: string;
  debit: number;
  credit: number;
}

/**
 * Member sub-ledger totals up to `asOf` (lines with `member_id IS NOT NULL`), one row per
 * (member, account). Feed `accountTotalsToLines`-style rows dated `asOf` to `memberBalances`.
 */
export async function getMemberAccountTotals(
  db: Db,
  asOf: string,
): Promise<MemberAccountTotalsRow[]> {
  assertDate(asOf, "asOf");
  const rows = await db
    .select({
      memberId: journalLines.memberId,
      accountCode: accounts.code,
      accountType: accounts.type,
      group: accounts.groupName,
      debit: sql<number>`sum(${journalLines.debitPaise})`,
      credit: sql<number>`sum(${journalLines.creditPaise})`,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(sql`${journalLines.memberId} is not null`, lte(journalLines.date, asOf)))
    .groupBy(journalLines.memberId, accounts.code, accounts.type, accounts.groupName)
    .orderBy(asc(journalLines.memberId), asc(accounts.code));
  return rows.map((r) => ({
    memberId: r.memberId!,
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: Number(r.debit),
    credit: Number(r.credit),
  }));
}

export interface MonthlyLedgerOptions {
  /** P&L rows are returned for whole months starting with the month that contains `from`. */
  from: string;
  /** Inclusive upper bound for every row. */
  asOf: string;
}

/**
 * The smallest set of ledger rows that reproduces monthly P&L, expenses-by-group and cash
 * balance exactly, grouped in SQL so the row count is bounded by months x accounts rather than
 * by the number of sales (Workers free plan: 10 ms CPU per request).
 *
 * - income/expense accounts: one row per (month, account) dated the 1st of the month, for the
 *   months from `from` up to `asOf`;
 * - cash accounts (`isCash`): one lifetime row per account up to `asOf`, dated `asOf`.
 *
 * Valid for any consumer that only looks at whole months, windows that end on `asOf`, and cash
 * balances (everything `computeKpis`, `monthlyPnl` and `expensesByGroup` do). It is NOT valid for
 * windows that start mid-month or for daily series; use `getLedgerLines` for those.
 */
export async function getMonthlyLedgerLines(
  db: Db,
  opts: MonthlyLedgerOptions,
): Promise<LedgerLine[]> {
  assertDate(opts.from, "from");
  assertDate(opts.asOf, "asOf");
  const firstMonth = `${opts.from.slice(0, 7)}-01`;
  const bucket = sql<string>`case when ${accounts.isCash} then '' else substr(${journalLines.date}, 1, 7) end`;
  const rows = await db
    .select({
      bucket,
      accountCode: accounts.code,
      accountType: accounts.type,
      group: accounts.groupName,
      debit: sql<number>`sum(${journalLines.debitPaise})`,
      credit: sql<number>`sum(${journalLines.creditPaise})`,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(
      and(
        lte(journalLines.date, opts.asOf),
        or(
          eq(accounts.isCash, true),
          and(inArray(accounts.type, ["income", "expense"]), gte(journalLines.date, firstMonth)),
        ),
      ),
    )
    .groupBy(bucket, accounts.code, accounts.type, accounts.groupName)
    .orderBy(asc(accounts.code), asc(bucket));
  return rows.map((r) => ({
    entryId: "aggregate",
    date: r.bucket === "" ? opts.asOf : `${r.bucket}-01`,
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: Number(r.debit),
    credit: Number(r.credit),
  }));
}

// ---------------------------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------------------------

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface BudgetInput {
  /** `YYYY-MM` */
  month: string;
  accountCode: string;
  amountPaise: number;
}

export async function upsertBudget(db: Db, input: BudgetInput, opts: Actor): Promise<void> {
  if (!MONTH_RE.test(input.month)) {
    throw new DbError("invalid", `month must be YYYY-MM, got "${input.month}"`);
  }
  assertNonNegativeInt(input.amountPaise, "amountPaise");
  const account = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.code, input.accountCode))
    .get();
  if (!account) throw new DbError("not_found", `Unknown account code "${input.accountCode}"`);
  await runBatch(db, [
    db
      .insert(budgets)
      .values({
        id: newId(),
        month: input.month,
        accountId: account.id,
        amountPaise: input.amountPaise,
      })
      .onConflictDoUpdate({
        target: [budgets.month, budgets.accountId],
        set: { amountPaise: input.amountPaise },
      }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "budget.upsert",
      entity: "budget",
      entityId: `${input.month}:${input.accountCode}`,
      details: { ...input },
    }),
  ]);
}

/**
 * Upsert many budgets at once: validates every row, one account lookup (the chart is small, so
 * the whole code list is read in one statement), then one atomic batch (multi-row INSERTs plus a
 * single audit row). Duplicate (month, account) rows collapse, last one wins.
 */
export async function upsertBudgets(
  db: Db,
  rows: ReadonlyArray<BudgetInput>,
  opts: Actor,
): Promise<{ count: number }> {
  const unique = new Map<string, BudgetInput>();
  for (const r of rows) {
    if (!MONTH_RE.test(r.month)) {
      throw new DbError("invalid", `month must be YYYY-MM, got "${r.month}"`, "month");
    }
    assertNonNegativeInt(r.amountPaise, "amountPaise");
    unique.set(`${r.month}|${r.accountCode}`, r);
  }
  if (unique.size === 0) return { count: 0 };
  const accountRows = await db.select({ id: accounts.id, code: accounts.code }).from(accounts);
  const idByCode = new Map(accountRows.map((a) => [a.code, a.id]));
  const values = [...unique.values()].map((r) => {
    const accountId = idByCode.get(r.accountCode);
    if (!accountId) {
      throw new DbError("not_found", `Unknown account code "${r.accountCode}"`, "accountCode");
    }
    return { id: newId(), month: r.month, accountId, amountPaise: r.amountPaise };
  });
  const statements: Statement[] = chunk(
    values,
    rowsPerInsert(Object.keys(getTableColumns(budgets)).length),
  ).map((part) =>
    db
      .insert(budgets)
      .values(part)
      .onConflictDoUpdate({
        target: [budgets.month, budgets.accountId],
        set: { amountPaise: sql`excluded.amount_paise` },
      }),
  );
  statements.push(
    auditStatement(db, {
      actorId: opts.actorId,
      action: "budget.upsert_bulk",
      entity: "budget",
      details: { rows: values.length },
    }),
  );
  await runBatch(db, statements);
  return { count: values.length };
}

/** Budgets for the given months as core `BudgetRow[]` (feed to `budgetVsActual`). */
export async function listBudgets(
  db: Db,
  months: readonly string[],
): Promise<Array<{ month: string; accountCode: string; amount: number }>> {
  if (months.length === 0) return [];
  const rows: Array<{ month: string; accountCode: string; amount: number }> = [];
  for (const part of chunk(months, 90)) {
    rows.push(
      ...(await db
        .select({
          month: budgets.month,
          accountCode: accounts.code,
          amount: budgets.amountPaise,
        })
        .from(budgets)
        .innerJoin(accounts, eq(accounts.id, budgets.accountId))
        .where(inArray(budgets.month, part))),
    );
  }
  return rows.sort(
    (a, b) => a.month.localeCompare(b.month) || a.accountCode.localeCompare(b.accountCode),
  );
}

// ---------------------------------------------------------------------------------------------
// Razorpay mirrors
// ---------------------------------------------------------------------------------------------

export interface PaymentInput {
  razorpayPaymentId: string;
  status: string;
  amountPaise: number;
  orderId?: string | null;
  razorpaySubscriptionId?: string | null;
  productId?: string | null;
  feePaise?: number;
  taxPaise?: number;
  refundedPaise?: number;
  currency?: string;
  method?: string | null;
  capturedAt?: string | null;
  settledAt?: string | null;
  journalEntryId?: string | null;
}

/** Insert or update by `razorpayPaymentId`. Omitted optional fields keep their stored value. */
export async function upsertPayment(
  db: Db,
  input: PaymentInput,
  opts: Actor,
): Promise<{ id: string; created: boolean }> {
  assertNonNegativeInt(input.amountPaise, "amountPaise");
  for (const k of ["feePaise", "taxPaise", "refundedPaise"] as const) {
    if (input[k] !== undefined) assertNonNegativeInt(input[k], k);
  }
  const existing = await db
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.razorpayPaymentId, input.razorpayPaymentId))
    .get();
  const id = existing?.id ?? newId();
  const { razorpayPaymentId, ...rest } = input;
  const mutable = pickDefined(rest);
  await runBatch(db, [
    db
      .insert(payments)
      .values({
        ...mutable,
        id,
        razorpayPaymentId,
        status: input.status,
        amountPaise: input.amountPaise,
      })
      .onConflictDoUpdate({ target: payments.razorpayPaymentId, set: mutable }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: existing ? "payment.update" : "payment.create",
      entity: "payment",
      entityId: id,
      details: { razorpayPaymentId, status: input.status, amountPaise: input.amountPaise },
    }),
  ]);
  return { id, created: !existing };
}

export interface SubscriptionInput {
  razorpaySubscriptionId: string;
  status: (typeof SUBSCRIPTION_STATUSES)[number];
  planId?: string | null;
  productId?: string | null;
  mrrPaise?: number;
  startedAt?: string | null;
  cancelledAt?: string | null;
  currentEnd?: string | null;
}

export async function upsertSubscription(
  db: Db,
  input: SubscriptionInput,
  opts: Actor,
): Promise<{ id: string; created: boolean }> {
  if (!SUBSCRIPTION_STATUSES.includes(input.status)) {
    throw new DbError("invalid", `Unknown subscription status "${input.status}"`);
  }
  if (input.mrrPaise !== undefined) assertNonNegativeInt(input.mrrPaise, "mrrPaise");
  const existing = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(eq(subscriptions.razorpaySubscriptionId, input.razorpaySubscriptionId))
    .get();
  const id = existing?.id ?? newId();
  const { razorpaySubscriptionId, ...rest } = input;
  const mutable = { ...pickDefined(rest), updatedAt: nowIso() };
  await runBatch(db, [
    db
      .insert(subscriptions)
      .values({ ...mutable, id, razorpaySubscriptionId, status: input.status })
      .onConflictDoUpdate({ target: subscriptions.razorpaySubscriptionId, set: mutable }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: existing ? "subscription.update" : "subscription.create",
      entity: "subscription",
      entityId: id,
      details: { razorpaySubscriptionId, status: input.status },
    }),
  ]);
  return { id, created: !existing };
}

export async function listSubscriptions(
  db: Db,
  opts: { status?: Subscription["status"] } = {},
): Promise<Subscription[]> {
  const q = db.select().from(subscriptions);
  return (opts.status ? q.where(eq(subscriptions.status, opts.status)) : q).orderBy(
    desc(subscriptions.createdAt),
  );
}

export async function listPayments(
  db: Db,
  opts: { range?: LedgerRange; limit?: number } = {},
): Promise<Payment[]> {
  assertRange(opts.range);
  const day = sql`substr(${payments.capturedAt}, 1, 10)`;
  const where: SQL[] = [];
  if (opts.range?.start) where.push(sql`${day} >= ${opts.range.start}`);
  if (opts.range?.end) where.push(sql`${day} <= ${opts.range.end}`);
  return db
    .select()
    .from(payments)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(payments.capturedAt), desc(payments.id))
    .limit(clampLimit(opts.limit, 100, 500));
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export interface Settings {
  gstRegistered: boolean;
  gstin: string | null;
  homeStateCode: string | null;
  gstFiling: (typeof GST_FILING_MODES)[number];
  businessName: string;
}

export const DEFAULT_SETTINGS: Settings = {
  gstRegistered: false,
  gstin: null,
  homeStateCode: null,
  gstFiling: "monthly",
  businessName: "",
};

const SETTING_KEYS: Record<keyof Settings, string> = {
  gstRegistered: "gst_registered",
  gstin: "gstin",
  homeStateCode: "home_state_code",
  gstFiling: "gst_filing",
  businessName: "business_name",
};

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function parseSetting<K extends keyof Settings>(key: K, raw: string | undefined): Settings[K] {
  const dflt = DEFAULT_SETTINGS[key];
  if (raw === undefined) return dflt;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return dflt;
  }
  switch (key) {
    case "gstRegistered":
      return (typeof value === "boolean" ? value : dflt) as Settings[K];
    case "gstFiling":
      return (
        GST_FILING_MODES.includes(value as Settings["gstFiling"]) ? value : dflt
      ) as Settings[K];
    case "businessName":
      return (typeof value === "string" ? value : dflt) as Settings[K];
    default:
      return (typeof value === "string" ? value : null) as Settings[K];
  }
}

/**
 * One raw settings value by its stored key (e.g. `backup_state`), `null` when missing. For
 * machine state the typed `Settings` do not cover; one indexed read.
 */
export async function getSettingValue(db: Db, key: string): Promise<string | null> {
  const row = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .get();
  return row?.value ?? null;
}

/** All settings with defaults filled in for anything missing or malformed. */
export async function getSettings(db: Db): Promise<Settings> {
  const rows = await db.select({ key: settings.key, value: settings.value }).from(settings);
  const raw = new Map(rows.map((r) => [r.key, r.value]));
  return {
    gstRegistered: parseSetting("gstRegistered", raw.get(SETTING_KEYS.gstRegistered)),
    gstin: parseSetting("gstin", raw.get(SETTING_KEYS.gstin)),
    homeStateCode: parseSetting("homeStateCode", raw.get(SETTING_KEYS.homeStateCode)),
    gstFiling: parseSetting("gstFiling", raw.get(SETTING_KEYS.gstFiling)),
    businessName: parseSetting("businessName", raw.get(SETTING_KEYS.businessName)),
  };
}

function validateSetting<K extends keyof Settings>(key: K, value: Settings[K]): Settings[K] {
  switch (key) {
    case "gstRegistered":
      if (typeof value !== "boolean")
        throw new DbError("invalid", "gstRegistered must be a boolean");
      return value;
    case "gstFiling":
      if (!GST_FILING_MODES.includes(value as Settings["gstFiling"])) {
        throw new DbError("invalid", `gstFiling must be one of ${GST_FILING_MODES.join(", ")}`);
      }
      return value;
    case "businessName":
      if (typeof value !== "string") throw new DbError("invalid", "businessName must be text");
      return value.trim() as Settings[K];
    case "gstin": {
      if (value === null || value === "") return null as Settings[K];
      const gstin = String(value).trim().toUpperCase();
      if (!GSTIN_RE.test(gstin)) throw new DbError("invalid", "That GSTIN does not look valid");
      return gstin as Settings[K];
    }
    case "homeStateCode": {
      if (value === null || value === "") return null as Settings[K];
      try {
        return normalizeStateCode(String(value)) as Settings[K];
      } catch {
        throw new DbError("invalid", `Unknown GST state code "${String(value)}"`);
      }
    }
    default:
      throw new DbError("invalid", `Unknown setting "${String(key)}"`);
  }
}

/** Typed setting write (camelCase key, e.g. `setSetting(db, "gstRegistered", true, ...)`). */
export async function setSetting<K extends keyof Settings>(
  db: Db,
  key: K,
  value: Settings[K],
  opts: Actor,
): Promise<void> {
  const clean = validateSetting(key, value);
  const json = JSON.stringify(clean);
  await runBatch(db, [
    db
      .insert(settings)
      .values({ key: SETTING_KEYS[key], value: json })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: json, updatedAt: nowIso() },
      }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "setting.set",
      entity: "setting",
      entityId: SETTING_KEYS[key],
      details: { value: clean },
    }),
  ]);
}

/**
 * Update several settings atomically. Every provided field is validated before anything is
 * written (`undefined` fields are left alone); one multi-row UPSERT plus one audit row go in a
 * single batch. A bad value throws `DbError("invalid")` whose `field` and message name the field.
 * Returns the settings as stored afterwards.
 */
export async function setSettings(
  db: Db,
  partial: Partial<Settings>,
  opts: Actor,
): Promise<Settings> {
  const clean: Partial<Settings> = {};
  for (const [key, value] of Object.entries(partial)) {
    if (value === undefined) continue;
    if (!(key in SETTING_KEYS)) {
      throw new DbError("invalid", `${key}: unknown setting`, key);
    }
    try {
      (clean as Record<string, unknown>)[key] = validateSetting(
        key as keyof Settings,
        value as never,
      );
    } catch (err) {
      if (err instanceof DbError) throw new DbError("invalid", `${key}: ${err.message}`, key);
      throw err;
    }
  }
  const keys = Object.keys(clean) as Array<keyof Settings>;
  if (keys.length === 0) return getSettings(db);
  await runBatch(db, [
    db
      .insert(settings)
      .values(keys.map((k) => ({ key: SETTING_KEYS[k], value: JSON.stringify(clean[k]) })))
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`excluded.value`, updatedAt: nowIso() },
      }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "setting.set_many",
      entity: "setting",
      details: { ...clean },
    }),
  ]);
  return getSettings(db);
}
