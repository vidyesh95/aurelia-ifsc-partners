/**
 * Reports over flattened ledger lines. Pure functions: the db layer joins entries, lines and
 * accounts into `LedgerLine[]` and hands them in.
 *
 * Sign conventions:
 * - Income and expense amounts are positive in their normal direction: revenue is
 *   credit - debit (a refund reduces it), expense is debit - credit.
 * - `net` = income - expenses (negative = loss).
 * - `balances()` signs each account by its normal side (see accounts.ts).
 * - Date ranges are inclusive `{ start, end }` ISO dates in IST.
 * - Names come from `INDIA_DEFAULT_ACCOUNTS` unless a custom list is passed; unknown codes fall
 *   back to the code as name.
 */
import {
  ACCOUNT_CODES,
  INDIA_DEFAULT_ACCOUNTS,
  signedBalance,
  type AccountDef,
  type AccountType,
} from "./accounts.ts";
import type { EntryDraft } from "./ledger.ts";
import { inRange, monthKey, type DateRange, type MonthKey } from "./fy.ts";
import { assertPaise, percentBp, type Paise } from "./money.ts";

export interface LedgerLine {
  entryId: string;
  date: string;
  accountCode: string;
  accountType: AccountType;
  group: string;
  debit: Paise;
  credit: Paise;
  memberId?: string | null;
  productId?: string | null;
}

/** Flatten an entry draft into ledger lines (handy for tests, previews and imports). */
export function toLedgerLines(
  entry: EntryDraft,
  entryId: string,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): LedgerLine[] {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  return entry.lines.map((l) => {
    const acct = byCode.get(l.accountCode);
    if (!acct) throw new RangeError(`Unknown account code "${l.accountCode}"`);
    return {
      entryId,
      date: entry.date,
      accountCode: l.accountCode,
      accountType: acct.type,
      group: acct.group,
      debit: l.debit,
      credit: l.credit,
      memberId: l.memberId ?? null,
      productId: l.productId ?? null,
    };
  });
}

function accountIndex(accounts: readonly AccountDef[]): ReadonlyMap<string, AccountDef> {
  return new Map(accounts.map((a) => [a.code, a]));
}

/** Amount in the account type's normal direction for P&L types (income: cr-dr, expense: dr-cr). */
function pnlAmount(line: LedgerLine): Paise {
  return signedBalance(line.accountType, line.debit, line.credit);
}

function addTo<K>(map: Map<K, number>, key: K, amount: number): void {
  map.set(key, (map.get(key) ?? 0) + amount);
}

export interface PnlAccountRow {
  code: string;
  name: string;
  type: AccountType;
  group: string;
  amount: Paise;
}

export interface ProfitAndLoss {
  income: Paise;
  expenses: Paise;
  net: Paise;
  /** net / income in bp; null when there is no (positive) income. */
  marginBp: number | null;
  /** Income and expense accounts with activity in the range, sorted by code. */
  byAccount: PnlAccountRow[];
}

function marginOf(net: Paise, income: Paise): number | null {
  return income > 0 ? percentBp(net, income) : null;
}

export function profitAndLoss(
  lines: readonly LedgerLine[],
  range: DateRange,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): ProfitAndLoss {
  const idx = accountIndex(accounts);
  const perAccount = new Map<string, { type: AccountType; group: string; amount: Paise }>();
  let income = 0;
  let expenses = 0;
  for (const l of lines) {
    if (!inRange(l.date, range)) continue;
    if (l.accountType !== "income" && l.accountType !== "expense") continue;
    const amount = pnlAmount(l);
    if (l.accountType === "income") income += amount;
    else expenses += amount;
    const row = perAccount.get(l.accountCode) ?? { type: l.accountType, group: l.group, amount: 0 };
    row.amount += amount;
    perAccount.set(l.accountCode, row);
  }
  const byAccount = [...perAccount.entries()]
    .map(([code, r]) => ({
      code,
      name: idx.get(code)?.name ?? code,
      type: r.type,
      group: r.group,
      amount: r.amount,
    }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const net = income - expenses;
  assertPaise(net, "net");
  return { income, expenses, net, marginBp: marginOf(net, income), byAccount };
}

export interface MonthlyPnlRow {
  month: MonthKey;
  income: Paise;
  expenses: Paise;
  net: Paise;
}

/** One row per requested month (in the order given), zeros where nothing happened. */
export function monthlyPnl(
  lines: readonly LedgerLine[],
  months: readonly MonthKey[],
): MonthlyPnlRow[] {
  const rows = new Map<MonthKey, MonthlyPnlRow>(
    months.map((month) => [month, { month, income: 0, expenses: 0, net: 0 }]),
  );
  for (const l of lines) {
    const row = rows.get(monthKey(l.date));
    if (!row) continue;
    if (l.accountType === "income") row.income += pnlAmount(l);
    else if (l.accountType === "expense") row.expenses += pnlAmount(l);
  }
  return months.map((m) => {
    const row = rows.get(m)!;
    row.net = row.income - row.expenses;
    return row;
  });
}

export interface ProductPnlRow {
  /** `null` = lines not tagged with a product. */
  productId: string | null;
  income: Paise;
  expenses: Paise;
  net: Paise;
  marginBp: number | null;
}

/** P&L per product tag, sorted by income (desc). Untagged lines are grouped under `null`. */
export function pnlByProduct(lines: readonly LedgerLine[], range: DateRange): ProductPnlRow[] {
  const rows = new Map<string | null, { income: Paise; expenses: Paise }>();
  for (const l of lines) {
    if (!inRange(l.date, range)) continue;
    if (l.accountType !== "income" && l.accountType !== "expense") continue;
    const key = l.productId ?? null;
    const row = rows.get(key) ?? { income: 0, expenses: 0 };
    if (l.accountType === "income") row.income += pnlAmount(l);
    else row.expenses += pnlAmount(l);
    rows.set(key, row);
  }
  return [...rows.entries()]
    .map(([productId, r]) => {
      const net = r.income - r.expenses;
      return {
        productId,
        income: r.income,
        expenses: r.expenses,
        net,
        marginBp: marginOf(net, r.income),
      };
    })
    .sort((a, b) => b.income - a.income || String(a.productId).localeCompare(String(b.productId)));
}

export interface ExpenseGroupRow {
  group: string;
  amount: Paise;
}

/** Expense totals by account group, largest first. */
export function expensesByGroup(lines: readonly LedgerLine[], range: DateRange): ExpenseGroupRow[] {
  const totals = new Map<string, Paise>();
  for (const l of lines) {
    if (l.accountType !== "expense" || !inRange(l.date, range)) continue;
    addTo(totals, l.group, pnlAmount(l));
  }
  return [...totals.entries()]
    .map(([group, amount]) => ({ group, amount }))
    .sort((a, b) => b.amount - a.amount || a.group.localeCompare(b.group));
}

/**
 * Cumulative balance of every account that has lines dated on or before `asOf`, signed by the
 * account's normal side. Income/expense balances are lifetime totals (there is no year-end
 * close); use `profitAndLoss` for period figures.
 */
export function balances(lines: readonly LedgerLine[], asOf: string): Map<string, Paise> {
  const result = new Map<string, Paise>();
  for (const l of lines) {
    if (l.date > asOf) continue;
    addTo(result, l.accountCode, signedBalance(l.accountType, l.debit, l.credit));
  }
  return result;
}

/** Sum of balances of accounts flagged `isCash` (bank + cash in hand; not Razorpay clearing). */
export function cashBalance(
  lines: readonly LedgerLine[],
  asOf: string,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): Paise {
  const cashCodes = new Set(accounts.filter((a) => a.isCash).map((a) => a.code));
  let total = 0;
  for (const [code, balance] of balances(lines, asOf)) {
    if (cashCodes.has(code)) total += balance;
  }
  return total;
}

export interface GstHead {
  output: Paise;
  input: Paise;
  /** output - input */
  net: Paise;
}

export interface GstSummary {
  /** GST collected on sales (credit - debit on output accounts) in the range. */
  outputTax: Paise;
  /** GST paid on purchases that is claimable (debit - credit on input accounts) in the range. */
  inputTax: Paise;
  /** outputTax - inputTax. Positive = pay the government; negative = excess credit to carry forward. */
  netPayable: Paise;
  byHead: { cgst: GstHead; sgst: GstHead; igst: GstHead };
}

/**
 * GST position for a period. This is a simple head-wise net; it does not apply the statutory
 * cross-utilisation order of IGST/CGST/SGST credits, so ask your CA before filing.
 */
export function gstSummary(
  lines: readonly LedgerLine[],
  range: DateRange,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): GstSummary {
  const roles = new Map(accounts.filter((a) => a.gstRole).map((a) => [a.code, a.gstRole!]));
  const head = (): GstHead => ({ output: 0, input: 0, net: 0 });
  const byHead = { cgst: head(), sgst: head(), igst: head() };
  for (const l of lines) {
    const role = roles.get(l.accountCode);
    if (!role || !inRange(l.date, range)) continue;
    const [direction, h] = role.split("_") as ["input" | "output", "cgst" | "sgst" | "igst"];
    if (direction === "output") byHead[h].output += l.credit - l.debit;
    else byHead[h].input += l.debit - l.credit;
  }
  let outputTax = 0;
  let inputTax = 0;
  for (const h of Object.values(byHead)) {
    h.net = h.output - h.input;
    outputTax += h.output;
    inputTax += h.input;
  }
  return { outputTax, inputTax, netPayable: outputTax - inputTax, byHead };
}

export interface BudgetRow {
  month: MonthKey;
  accountCode: string;
  amount: Paise;
}

export interface BudgetVsActualRow {
  month: MonthKey;
  accountCode: string;
  budget: Paise;
  /** In the account's normal direction (expense: debit - credit; income: credit - debit). */
  actual: Paise;
  /** actual - budget. For expenses positive = overspent; for income positive = beat target. */
  variance: Paise;
  /** actual / budget in bp; null when budget is 0. */
  usedBp: number | null;
}

/**
 * One row per (month, account) that has a budget, limited to `months`. Duplicate budget rows
 * for the same month and account are summed. Sorted by month then account code.
 */
export function budgetVsActual(
  lines: readonly LedgerLine[],
  budgets: readonly BudgetRow[],
  months: readonly MonthKey[],
): BudgetVsActualRow[] {
  const wanted = new Set(months);
  const budgetMap = new Map<string, { month: MonthKey; accountCode: string; budget: Paise }>();
  for (const b of budgets) {
    if (!wanted.has(b.month)) continue;
    const key = `${b.month}|${b.accountCode}`;
    const row = budgetMap.get(key) ?? { month: b.month, accountCode: b.accountCode, budget: 0 };
    row.budget += b.amount;
    budgetMap.set(key, row);
  }
  const actuals = new Map<string, Paise>();
  for (const l of lines) {
    const key = `${monthKey(l.date)}|${l.accountCode}`;
    if (budgetMap.has(key)) addTo(actuals, key, signedBalance(l.accountType, l.debit, l.credit));
  }
  return [...budgetMap.entries()]
    .map(([key, b]) => {
      const actual = actuals.get(key) ?? 0;
      return { ...b, actual, variance: actual - b.budget, usedBp: percentBp(actual, b.budget) };
    })
    .sort((a, b) => a.month.localeCompare(b.month) || a.accountCode.localeCompare(b.accountCode));
}

export interface MemberBalance {
  memberId: string;
  /** Capital introduced, net of reversals (3000, credit - debit). */
  capital: Paise;
  /** Money taken out (3100, debit - credit). */
  drawings: Paise;
  /** What the business still owes the member for out-of-pocket spend (2000, credit - debit). */
  reimbursable: Paise;
}

/** Per-partner sub-ledger balances (optionally up to `asOf`), sorted by member id. */
export function memberBalances(lines: readonly LedgerLine[], asOf?: string): MemberBalance[] {
  const rows = new Map<string, MemberBalance>();
  for (const l of lines) {
    if (!l.memberId || (asOf !== undefined && l.date > asOf)) continue;
    const kind =
      l.accountCode === ACCOUNT_CODES.PARTNER_CAPITAL
        ? "capital"
        : l.accountCode === ACCOUNT_CODES.PARTNER_DRAWINGS
          ? "drawings"
          : l.accountCode === ACCOUNT_CODES.REIMBURSEMENTS_PAYABLE
            ? "reimbursable"
            : null;
    if (!kind) continue;
    const row = rows.get(l.memberId) ?? {
      memberId: l.memberId,
      capital: 0,
      drawings: 0,
      reimbursable: 0,
    };
    row[kind] += kind === "drawings" ? l.debit - l.credit : l.credit - l.debit;
    rows.set(l.memberId, row);
  }
  return [...rows.values()].sort((a, b) => a.memberId.localeCompare(b.memberId));
}
