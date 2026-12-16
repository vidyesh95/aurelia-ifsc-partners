/**
 * Dashboard KPIs computed from ledger lines plus operational data (subscriptions, content,
 * work logs). Every KPI that can be undefined (division by zero) is `null` rather than 0.
 *
 * Window definitions (all dates IST, `asOf` inclusive):
 * - MTD: first day of asOf's month .. asOf.   FYTD: first day of the financial year .. asOf.
 * - "last 30d": the 30 days ending on asOf (asOf-29 .. asOf).
 * - "last 3 full months" / "last full month": completed calendar months before asOf's month.
 *   Using full months keeps burn, CAC and growth figures stable through the month.
 *
 * Sign / unit conventions: money is paise; rates are bp; `runwayMonths` is months with one
 * decimal; `ltvToCac` is a plain ratio with two decimals.
 */
import { ACCOUNT_CODES, INDIA_DEFAULT_ACCOUNTS, type AccountDef } from "./accounts.ts";
import {
  addDays,
  addMonths,
  fyOf,
  fyRange,
  inRange,
  monthKey,
  monthRange,
  type DateRange,
} from "./fy.ts";
import { mulDivRound, percentBp, roundDiv, type Paise } from "./money.ts";
import {
  cashBalance,
  expensesByGroup,
  monthlyPnl,
  profitAndLoss,
  type LedgerLine,
} from "./reports.ts";

export interface SubscriptionInput {
  id: string;
  status: "active" | "cancelled" | "paused";
  /** Monthly recurring revenue in paise (ex-GST). */
  mrr: Paise;
  startedAt: string;
  cancelledAt?: string | null;
}

export interface ContentMetricInput {
  contentId: string;
  date: string;
  views: number;
  siteClicks: number;
}

export interface ContentInput {
  id: string;
  kind: "free" | "premium";
  publishedAt?: string | null;
}

export interface WorkLogInput {
  memberId: string;
  date: string;
  minutes: number;
}

/**
 * Everything `computeKpis` needs to know about subscriptions, pre-counted. Lets a caller on a
 * tight CPU budget aggregate in SQL instead of loading every subscriber; see
 * `aggregateSubscriptions` for the reference definition (and `subscriptionWindows` for the dates).
 * Pending subscriptions are not counted anywhere.
 */
export interface SubscriptionAggregates {
  /** Subscriptions with status `active`. */
  activeCount: number;
  /** Sum of `mrr` over the active ones. */
  activeMrr: Paise;
  /** Subscribers who were live on the day before the 30-day window (the churn denominator). */
  atRisk: number;
  /** Of those, how many cancelled inside the 30-day window. */
  churned30: number;
  /** Subscriptions started in the last 3 full months (the CAC denominator). */
  newLast3m: number;
  /** Subscriptions started inside the 30-day window. */
  new30: number;
}

export interface KpiInputs {
  lines: LedgerLine[];
  asOf: string;
  subscriptions: SubscriptionInput[];
  /** When present, used instead of `subscriptions` (which may then be empty). */
  subscriptionAggregates?: SubscriptionAggregates;
  contentMetrics: ContentMetricInput[];
  content: ContentInput[];
  workLogs: WorkLogInput[];
}

export interface CostGrowthRow {
  group: string;
  /** Spend in the last full month. */
  current: Paise;
  /** Spend in the full month before that. */
  previous: Paise;
  /** (current - previous) / previous in bp; null when previous is 0. */
  growthBp: number | null;
}

export interface Kpis {
  revenueMtd: Paise;
  expensesMtd: Paise;
  netMtd: Paise;
  revenueFytd: Paise;
  expensesFytd: Paise;
  netFytd: Paise;
  marginBpFytd: number | null;
  cash: Paise;
  avgMonthlyBurn3m: Paise;
  runwayMonths: number | null;
  mrr: Paise;
  activeSubs: number;
  churnBp30d: number | null;
  arpu: Paise | null;
  cac: Paise | null;
  ltv: Paise | null;
  ltvToCac: number | null;
  costGrowthByGroupMoM: CostGrowthRow[];
  ytToPaidConversionBp: number | null;
  revenuePerVideoFytd: Paise | null;
  revenuePerHourFytd: Paise | null;
}

export type KpiId = keyof Kpis;

export interface KpiDefinition {
  id: KpiId;
  label: string;
  unit: "paise" | "bp" | "months" | "count" | "ratio";
  description: string;
}

export const KPI_DEFINITIONS: readonly KpiDefinition[] = [
  {
    id: "revenueMtd",
    label: "Revenue (this month)",
    unit: "paise",
    description: "Money earned since the 1st of this month, before GST.",
  },
  {
    id: "expensesMtd",
    label: "Expenses (this month)",
    unit: "paise",
    description: "Money spent since the 1st of this month, before claimable GST.",
  },
  {
    id: "netMtd",
    label: "Net profit (this month)",
    unit: "paise",
    description: "Revenue minus expenses so far this month; negative means a loss.",
  },
  {
    id: "revenueFytd",
    label: "Revenue (this FY)",
    unit: "paise",
    description: "Money earned since 1 April, before GST.",
  },
  {
    id: "expensesFytd",
    label: "Expenses (this FY)",
    unit: "paise",
    description: "Money spent since 1 April, before claimable GST.",
  },
  {
    id: "netFytd",
    label: "Net profit (this FY)",
    unit: "paise",
    description: "Revenue minus expenses since 1 April; negative means a loss.",
  },
  {
    id: "marginBpFytd",
    label: "Profit margin (this FY)",
    unit: "bp",
    description: "Share of each rupee of revenue you keep as profit since 1 April.",
  },
  {
    id: "cash",
    label: "Cash in bank",
    unit: "paise",
    description: "Bank plus cash in hand today; money still waiting at Razorpay is not counted.",
  },
  {
    id: "avgMonthlyBurn3m",
    label: "Monthly burn",
    unit: "paise",
    description: "Average monthly loss over the last 3 full months; 0 if you made a profit.",
  },
  {
    id: "runwayMonths",
    label: "Runway",
    unit: "months",
    description:
      "How many months the cash lasts at the current burn; blank if you are not burning cash.",
  },
  {
    id: "mrr",
    label: "MRR",
    unit: "paise",
    description: "Monthly recurring revenue: what active subscribers pay you every month.",
  },
  {
    id: "activeSubs",
    label: "Active subscribers",
    unit: "count",
    description: "Subscribers who are currently paying (paused and cancelled are excluded).",
  },
  {
    id: "churnBp30d",
    label: "Churn (30 days)",
    unit: "bp",
    description: "Share of subscribers you had 30 days ago who have since cancelled.",
  },
  {
    id: "arpu",
    label: "ARPU",
    unit: "paise",
    description: "Average monthly revenue per active subscriber.",
  },
  {
    id: "cac",
    label: "CAC",
    unit: "paise",
    description: "Ads and marketing spend divided by new subscribers over the last 3 full months.",
  },
  {
    id: "ltv",
    label: "LTV",
    unit: "paise",
    description:
      "Expected revenue from one subscriber over their lifetime: ARPU divided by monthly churn.",
  },
  {
    id: "ltvToCac",
    label: "LTV : CAC",
    unit: "ratio",
    description:
      "How many rupees a subscriber brings back for each rupee spent winning them; 3 or more is healthy.",
  },
  {
    id: "costGrowthByGroupMoM",
    label: "Cost growth by group",
    unit: "bp",
    description:
      "How much each expense group grew or shrank in the last full month versus the month before.",
  },
  {
    id: "ytToPaidConversionBp",
    label: "YouTube to paid conversion",
    unit: "bp",
    description:
      "New subscribers in the last 30 days as a share of clicks from your videos to the site.",
  },
  {
    id: "revenuePerVideoFytd",
    label: "Revenue per video",
    unit: "paise",
    description: "Revenue since 1 April divided by the videos published since 1 April.",
  },
  {
    id: "revenuePerHourFytd",
    label: "Revenue per hour",
    unit: "paise",
    description: "Revenue since 1 April divided by the team hours logged since 1 April.",
  },
];

/** Last 30 days ending on asOf. */
export function last30d(asOf: string): DateRange {
  return { start: addDays(asOf, -29), end: asOf };
}

/** Month keys of the `n` full months before asOf's month, oldest first. */
export function lastFullMonths(asOf: string, n: number): string[] {
  const current = monthKey(asOf);
  return Array.from({ length: n }, (_, i) => addMonths(current, i - n));
}

/** The dates `computeKpis` evaluates subscriptions against, as of `asOf`. */
export function subscriptionWindows(asOf: string): {
  window30: DateRange;
  /** The day before the 30-day window: subscribers live then are the churn baseline. */
  baseline: string;
  /** First day of the oldest of the last 3 full months .. last day of the newest. */
  cacRange: DateRange;
} {
  const window30 = last30d(asOf);
  const burnMonths = lastFullMonths(asOf, 3);
  return {
    window30,
    baseline: addDays(window30.start, -1),
    cacRange: {
      start: monthRange(burnMonths[0]!).start,
      end: monthRange(burnMonths[burnMonths.length - 1]!).end,
    },
  };
}

/** Count subscriptions the way `computeKpis` needs them. Pending subscriptions must be excluded. */
export function aggregateSubscriptions(
  subs: readonly SubscriptionInput[],
  asOf: string,
): SubscriptionAggregates {
  const { window30, baseline, cacRange } = subscriptionWindows(asOf);
  const active = subs.filter((s) => s.status === "active");
  const atRisk = subs.filter((s) => activeOn(s, baseline));
  return {
    activeCount: active.length,
    activeMrr: active.reduce((acc, s) => acc + s.mrr, 0),
    atRisk: atRisk.length,
    churned30: atRisk.filter((s) => s.cancelledAt && inRange(s.cancelledAt, window30)).length,
    newLast3m: subs.filter((s) => inRange(s.startedAt, cacRange)).length,
    new30: subs.filter((s) => inRange(s.startedAt, window30)).length,
  };
}

function activeOn(sub: SubscriptionInput, date: string): boolean {
  if (sub.startedAt > date) return false;
  if (sub.cancelledAt) return sub.cancelledAt > date;
  return sub.status !== "cancelled"; // cancelled but undated: cannot be placed in time, treat as gone
}

function sumAccountDebitMinusCredit(
  lines: readonly LedgerLine[],
  range: DateRange,
  code: string,
): Paise {
  let total = 0;
  for (const l of lines) {
    if (l.accountCode === code && inRange(l.date, range)) total += l.debit - l.credit;
  }
  return total;
}

export function computeKpis(
  inputs: KpiInputs,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): Kpis {
  const { lines, asOf } = inputs;
  const mtdRange: DateRange = { start: monthRange(monthKey(asOf)).start, end: asOf };
  const fytdRange: DateRange = { start: fyRange(fyOf(asOf)).start, end: asOf };
  const mtd = profitAndLoss(lines, mtdRange, accounts);
  const fytd = profitAndLoss(lines, fytdRange, accounts);
  const cash = cashBalance(lines, asOf, accounts);

  // Burn and runway
  const burnMonths = lastFullMonths(asOf, 3);
  const burnNet = monthlyPnl(lines, burnMonths).reduce((acc, m) => acc + m.net, 0);
  const avgMonthlyBurn3m = burnNet < 0 ? roundDiv(-burnNet, 3) : 0;
  const runwayMonths =
    avgMonthlyBurn3m > 0 ? Math.round((Math.max(0, cash) / avgMonthlyBurn3m) * 10) / 10 : null;

  // Subscriptions
  const subs = inputs.subscriptionAggregates ?? aggregateSubscriptions(inputs.subscriptions, asOf);
  const activeSubs = subs.activeCount;
  const mrr = subs.activeMrr;
  const arpu = activeSubs > 0 ? roundDiv(mrr, activeSubs) : null;

  const window30 = last30d(asOf);
  const churnBp30d = subs.atRisk > 0 ? percentBp(subs.churned30, subs.atRisk) : null;

  // Acquisition economics over the last 3 full months
  const first = burnMonths[0]!;
  const last = burnMonths[burnMonths.length - 1]!;
  const cacRange: DateRange = { start: monthRange(first).start, end: monthRange(last).end };
  const adSpend = sumAccountDebitMinusCredit(lines, cacRange, ACCOUNT_CODES.EXP_ADS_MARKETING);
  const newSubs3m = subs.newLast3m;
  const cac = newSubs3m > 0 ? roundDiv(adSpend, newSubs3m) : null;
  const ltv =
    arpu !== null && churnBp30d !== null && churnBp30d > 0
      ? mulDivRound(arpu, 10_000, churnBp30d)
      : null;
  const ltvToCac =
    ltv !== null && cac !== null && cac > 0 ? Math.round((ltv / cac) * 100) / 100 : null;

  // Month-on-month cost growth by group (last full month vs the one before)
  const currentMonth = lastFullMonths(asOf, 1)[0]!;
  const previousMonth = addMonths(currentMonth, -1);
  const cur = new Map(
    expensesByGroup(lines, monthRange(currentMonth)).map((r) => [r.group, r.amount]),
  );
  const prev = new Map(
    expensesByGroup(lines, monthRange(previousMonth)).map((r) => [r.group, r.amount]),
  );
  const costGrowthByGroupMoM = [...new Set([...cur.keys(), ...prev.keys()])].sort().map((group) => {
    const current = cur.get(group) ?? 0;
    const previous = prev.get(group) ?? 0;
    return {
      group,
      current,
      previous,
      growthBp: previous === 0 ? null : percentBp(current - previous, previous),
    };
  });

  // Funnel
  const clicks30 = inputs.contentMetrics
    .filter((m) => inRange(m.date, window30))
    .reduce((acc, m) => acc + m.siteClicks, 0);
  const newSubs30 = subs.new30;
  const ytToPaidConversionBp = clicks30 > 0 ? percentBp(newSubs30, clicks30) : null;

  // Productivity
  const videos = inputs.content.filter(
    (c) => c.publishedAt && inRange(c.publishedAt, fytdRange),
  ).length;
  const minutes = Math.round(
    inputs.workLogs
      .filter((w) => inRange(w.date, fytdRange))
      .reduce((acc, w) => acc + w.minutes, 0),
  );

  return {
    revenueMtd: mtd.income,
    expensesMtd: mtd.expenses,
    netMtd: mtd.net,
    revenueFytd: fytd.income,
    expensesFytd: fytd.expenses,
    netFytd: fytd.net,
    marginBpFytd: fytd.marginBp,
    cash,
    avgMonthlyBurn3m,
    runwayMonths,
    mrr,
    activeSubs,
    churnBp30d,
    arpu,
    cac,
    ltv,
    ltvToCac,
    costGrowthByGroupMoM,
    ytToPaidConversionBp,
    revenuePerVideoFytd: videos > 0 ? roundDiv(fytd.income, videos) : null,
    revenuePerHourFytd: minutes > 0 ? mulDivRound(fytd.income, 60, minutes) : null,
  };
}
