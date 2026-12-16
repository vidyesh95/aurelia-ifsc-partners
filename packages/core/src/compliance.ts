/**
 * Upcoming statutory due dates for a small Indian business.
 *
 * Verify dates with your CA; rules change. These are the standard calendar dates and ignore
 * weekends/holiday extensions, notified relief, state-specific variations and your own
 * registration type. Treat the output as a reminder list, not legal advice.
 *
 * Defaults implemented:
 * - GSTR-1 on the 11th and GSTR-3B on the 20th of the month after the tax period (monthly filers).
 * - QRMP filers: GSTR-1 on the 13th and GSTR-3B on the 22nd of the month after each quarter,
 *   plus the PMT-06 monthly tax payment on the 25th for the first two months of a quarter.
 * - TDS deposit on the 7th of the month after the deduction, except deductions made in March,
 *   which are due on 30 April (the government account-year-end rule for non-government deductors).
 * - Advance tax on 15 Jun (15%), 15 Sep (45%), 15 Dec (75%) and 15 Mar (100%) of the year's tax.
 */
import {
  addDays,
  addMonths,
  daysBetween,
  fyOf,
  fyStartYear,
  makeDate,
  monthKey,
  monthLabel,
  parseMonthKey,
} from "./fy.ts";

export type ObligationCategory = "gst" | "tds" | "income_tax";

export interface ComplianceSettings {
  gstRegistered: boolean;
  gstFiling: "monthly" | "qrmp";
}

export interface Obligation {
  /** Stable across runs, e.g. "gstr3b:2026-11", "tds:2026-11", "advance_tax:2026-27:3". */
  id: string;
  title: string;
  /** ISO date (IST). */
  dueDate: string;
  category: ObligationCategory;
  /** Whole days from `today` to `dueDate` (0 = due today). */
  daysUntil: number;
}

const ADVANCE_TAX = [
  { n: 1, month: 6, pct: 15 },
  { n: 2, month: 9, pct: 45 },
  { n: 3, month: 12, pct: 75 },
  { n: 4, month: 3, pct: 100 },
] as const;

/**
 * Obligations with a due date from `today` to `today + horizonDays` inclusive, soonest first.
 * Overdue items are not returned (the ledger does not know whether they were filed).
 */
export function upcomingObligations(
  today: string,
  settings: ComplianceSettings,
  horizonDays = 45,
): Obligation[] {
  const end = addDays(today, horizonDays);
  const out: Obligation[] = [];
  const push = (id: string, title: string, dueDate: string, category: ObligationCategory): void => {
    if (dueDate >= today && dueDate <= end) {
      out.push({ id, title, dueDate, category, daysUntil: daysBetween(today, dueDate) });
    }
  };

  // Walk the months in which due dates can fall; the tax period is the month before.
  for (let due = monthKey(today); due <= monthKey(end); due = addMonths(due, 1)) {
    const { year, month } = parseMonthKey(due);
    const periodKey = addMonths(due, -1);
    const period = monthLabel(periodKey);
    const dueOn = (day: number): string => makeDate(year, month, day);

    // March deductions are due on 30 April; every other month on the 7th of the next month.
    const tdsDay = parseMonthKey(periodKey).month === 3 ? 30 : 7;
    push(`tds:${periodKey}`, `Deposit TDS deducted in ${period}`, dueOn(tdsDay), "tds");

    if (!settings.gstRegistered) continue;
    if (settings.gstFiling === "monthly") {
      push(`gstr1:${periodKey}`, `File GSTR-1 (sales return) for ${period}`, dueOn(11), "gst");
      push(`gstr3b:${periodKey}`, `File GSTR-3B and pay GST for ${period}`, dueOn(20), "gst");
    } else if (parseMonthKey(periodKey).month % 3 === 0) {
      const quarter = `${monthLabel(addMonths(periodKey, -2))} to ${period}`;
      push(
        `gstr1:${periodKey}`,
        `File GSTR-1 (quarterly sales return) for ${quarter}`,
        dueOn(13),
        "gst",
      );
      push(`gstr3b:${periodKey}`, `File GSTR-3B and pay GST for ${quarter}`, dueOn(22), "gst");
    } else {
      push(`pmt06:${periodKey}`, `Pay GST for ${period} using challan PMT-06`, dueOn(25), "gst");
    }
  }

  for (let y = fyStartYear(fyOf(today)); y <= fyStartYear(fyOf(end)); y++) {
    const label = fyOf(makeDate(y, 4, 1));
    for (const { n, month, pct } of ADVANCE_TAX) {
      push(
        `advance_tax:${label}:${n}`,
        `Pay advance tax instalment ${n} of 4 (${pct}% of the year's tax), FY ${label}`,
        makeDate(month <= 3 ? y + 1 : y, month, 15),
        "income_tax",
      );
    }
  }

  return out.sort((a, b) =>
    a.dueDate === b.dueDate ? a.id.localeCompare(b.id) : a.dueDate.localeCompare(b.dueDate),
  );
}
