import { addMonths, monthlyPnl, type MonthlyPnlRow } from "@aurelia/core";
import { getMonthlyLedgerLines, type Db } from "@aurelia/db";
import { monthRange } from "./format";

/**
 * The P&L row for the month before `asOfMonth`. Usually it is already in the FY's monthly rows;
 * for April it is the previous FY's March, which the current FY's rows do not contain, so it is
 * read with one grouped query.
 */
export async function previousMonthRow(
  db: Db,
  monthly: readonly MonthlyPnlRow[],
  asOfMonth: string,
): Promise<{ month: string; row: MonthlyPnlRow | null }> {
  const month = addMonths(asOfMonth, -1);
  const known = monthly.find((m) => m.month === month);
  if (known) return { month, row: known };
  const lines = await getMonthlyLedgerLines(db, {
    from: monthRange(month).start,
    asOf: monthRange(month).end,
  });
  return { month, row: monthlyPnl(lines, [month])[0] ?? null };
}
