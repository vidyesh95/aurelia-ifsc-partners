/**
 * Rule-based insights for the daily cron. Each rule is a small pure function of `RuleContext`
 * that returns zero or more `InsightDraft`s written for a non-accountant founder: say what
 * happened, then what to do about it.
 *
 * `dedupeKey` = `<ruleId>:<period>` (plus a discriminator such as a product, group or
 * obligation id when a rule can fire several times in one period), so re-running the job daily
 * produces the same keys and the db layer can skip duplicates. `period` is the calendar month
 * (`YYYY-MM`) of `inputs.asOf`, or the month being analysed. The runway rule also includes the
 * severity so an escalation from "warn" to "critical" is surfaced again.
 *
 * Thresholds are exported constants so docs and tests can reference them.
 */
import { ACCOUNT_CODES } from "../accounts.ts";
import { addDays, daysBetween, fyOf, fyRange, monthKey, monthRange, monthLabel } from "../fy.ts";
import type { KpiInputs, Kpis } from "../kpis.ts";
import { last30d, lastFullMonths } from "../kpis.ts";
import { formatINR, formatIndianInt, percentBp, type Paise } from "../money.ts";
import type { Obligation, upcomingObligations } from "../compliance.ts";
import { balances, monthlyPnl, pnlByProduct, profitAndLoss } from "../reports.ts";

export type InsightSeverity = "info" | "warn" | "critical";

export interface InsightDraft {
  ruleId: string;
  severity: InsightSeverity;
  title: string;
  body: string;
  metrics: Record<string, number | null>;
  dedupeKey: string;
}

export interface RuleContext {
  kpis: Kpis;
  inputs: KpiInputs;
  obligations: ReturnType<typeof upcomingObligations>;
  /** Hours logged per member over the window the caller cares about (e.g. last 30 days). */
  memberHours: Array<{ memberId: string; hours: number }>;
  products: Array<{ id: string; name: string }>;
}

export interface InsightRule {
  id: string;
  evaluate(ctx: RuleContext): InsightDraft[];
}

function defineRule(id: string, fn: (ctx: RuleContext, id: string) => InsightDraft[]): InsightRule {
  return { id, evaluate: (ctx) => fn(ctx, id) };
}

export const THRESHOLDS = {
  runwayWarnMonths: 6,
  runwayCriticalMonths: 3,
  costGrowthBp: 2500,
  costGrowthMinIncrease: 500_000, // Rs 5,000
  churnBp: 800,
  ltvToCacMin: 3,
  saasGrowthBp: 1500,
  saasMinIncrease: 100_000, // Rs 1,000
  revenueFlatMaxGrowthBp: 500,
  lowClickRateBp: 100,
  lowClickMinViews: 1000,
  lowClickMinVideos: 4,
  hoursConcentrationBp: 6000,
  complianceDueDays: 5,
  noRevenueDays: 14,
  razorpayUnsettledDays: 7,
} as const;

const money = (p: Paise): string => formatINR(p, { compact: true });
const pct = (bp: number): string => `${Math.round(bp) / 100}%`;
const asOfMonth = (ctx: RuleContext): string => monthKey(ctx.inputs.asOf);

// 1. Runway ------------------------------------------------------------------------------------
export const runwayRule = defineRule("runway_low", (ctx, id) => {
  const { runwayMonths, cash, avgMonthlyBurn3m } = ctx.kpis;
  if (runwayMonths === null || runwayMonths >= THRESHOLDS.runwayWarnMonths) return [];
  const severity: InsightSeverity =
    runwayMonths < THRESHOLDS.runwayCriticalMonths ? "critical" : "warn";
  return [
    {
      ruleId: id,
      severity,
      title: `Cash runs out in about ${runwayMonths} months`,
      body:
        `You have ${money(cash)} in the bank and are losing about ${money(avgMonthlyBurn3m)} a month, ` +
        `so the money lasts roughly ${runwayMonths} months. Decide now: cut or pause non-essential ` +
        `spend, chase any unpaid income, or agree a partner capital top-up while you still have time.`,
      metrics: { runwayMonths, cash, avgMonthlyBurn3m },
      dedupeKey: `${id}:${asOfMonth(ctx)}:${severity}`,
    },
  ];
});

// 2. Two months of losses ----------------------------------------------------------------------
export const netLossStreakRule = defineRule("net_loss_streak", (ctx, id) => {
  const months = lastFullMonths(ctx.inputs.asOf, 2);
  const rows = monthlyPnl(ctx.inputs.lines, months);
  if (!rows.every((r) => r.net < 0)) return [];
  const [a, b] = rows as [(typeof rows)[number], (typeof rows)[number]];
  return [
    {
      ruleId: id,
      severity: "warn",
      title: "You have made a loss two months in a row",
      body:
        `${monthLabel(a.month)} lost ${money(-a.net)} and ${monthLabel(b.month)} lost ${money(-b.net)}. ` +
        `Look at the expense groups that grew and at what stopped selling, then fix the biggest one first.`,
      metrics: { lossPrevPrev: -a.net, lossPrev: -b.net },
      dedupeKey: `${id}:${monthKey(ctx.inputs.asOf)}`,
    },
  ];
});

// 3. Expense group spike -----------------------------------------------------------------------
export const costSpikeRule = defineRule("cost_spike", (ctx, id) => {
  const month = lastFullMonths(ctx.inputs.asOf, 1)[0]!;
  return ctx.kpis.costGrowthByGroupMoM
    .filter(
      (g) =>
        g.growthBp !== null &&
        g.growthBp > THRESHOLDS.costGrowthBp &&
        g.current - g.previous >= THRESHOLDS.costGrowthMinIncrease,
    )
    .map((g) => ({
      ruleId: id,
      severity: "warn" as const,
      title: `${g.group} spending jumped ${pct(g.growthBp!)}`,
      body:
        `${g.group} went from ${money(g.previous)} to ${money(g.current)} in ${monthLabel(month)}, ` +
        `${money(g.current - g.previous)} more than the month before. Open the entries for this group, ` +
        `check whether it is a one-off, and cancel or renegotiate anything recurring you do not need.`,
      metrics: {
        current: g.current,
        previous: g.previous,
        increase: g.current - g.previous,
        growthBp: g.growthBp,
      },
      dedupeKey: `${id}:${month}:${g.group}`,
    }));
});

// 4. Churn -------------------------------------------------------------------------------------
export const highChurnRule = defineRule("high_churn", (ctx, id) => {
  const churn = ctx.kpis.churnBp30d;
  if (churn === null || churn <= THRESHOLDS.churnBp) return [];
  return [
    {
      ruleId: id,
      severity: "warn",
      title: `${pct(churn)} of subscribers cancelled in the last 30 days`,
      body:
        `Healthy subscription businesses lose less than ${pct(THRESHOLDS.churnBp)} a month. ` +
        `Message the people who cancelled and ask why, and fix the top reason (content gaps, price, ` +
        `onboarding) before spending more on ads to replace them.`,
      metrics: { churnBp30d: churn, activeSubs: ctx.kpis.activeSubs },
      dedupeKey: `${id}:${asOfMonth(ctx)}`,
    },
  ];
});

// 5. LTV : CAC ---------------------------------------------------------------------------------
export const lowLtvToCacRule = defineRule("ltv_to_cac_low", (ctx, id) => {
  const { ltvToCac, ltv, cac } = ctx.kpis;
  if (ltvToCac === null || ltvToCac >= THRESHOLDS.ltvToCacMin) return [];
  return [
    {
      ruleId: id,
      severity: "warn",
      title: `Each subscriber returns only ${ltvToCac}x what it costs to win them`,
      body:
        `A subscriber is worth about ${money(ltv ?? 0)} over their lifetime but costs ${money(cac ?? 0)} to acquire. ` +
        `Aim for at least ${THRESHOLDS.ltvToCacMin}x. Shift budget to the channels that bring paying members, ` +
        `or work on keeping members longer, before scaling ad spend.`,
      metrics: { ltvToCac, ltv, cac },
      dedupeKey: `${id}:${asOfMonth(ctx)}`,
    },
  ];
});

// 6. Loss-making product -----------------------------------------------------------------------
export const productLossRule = defineRule("product_loss", (ctx, id) => {
  const fy = fyOf(ctx.inputs.asOf);
  const range = { start: fyRange(fy).start, end: ctx.inputs.asOf };
  const names = new Map(ctx.products.map((p) => [p.id, p.name]));
  return pnlByProduct(ctx.inputs.lines, range)
    .filter((r) => r.productId !== null && r.income > 0 && r.net < 0)
    .map((r) => {
      const name = names.get(r.productId!) ?? r.productId!;
      return {
        ruleId: id,
        severity: "warn" as const,
        title: `${name} is losing money this year`,
        body:
          `${name} has earned ${money(r.income)} but cost ${money(r.expenses)} since April, a loss of ` +
          `${money(-r.net)}. Review what is tagged to it: raise the price, cut its costs, or decide ` +
          `whether to stop selling it.`,
        metrics: { income: r.income, expenses: r.expenses, net: r.net, marginBp: r.marginBp },
        dedupeKey: `${id}:${fy}:${r.productId}`,
      };
    });
});

// 7. SaaS creep --------------------------------------------------------------------------------
export const saasCreepRule = defineRule("saas_creep", (ctx, id) => {
  const [prevMonth, month] = lastFullMonths(ctx.inputs.asOf, 2) as [string, string];
  const spend = (m: string): Paise =>
    profitAndLoss(ctx.inputs.lines, monthRange(m)).byAccount.find(
      (a) => a.code === ACCOUNT_CODES.EXP_SOFTWARE,
    )?.amount ?? 0;
  const revenue = (m: string): Paise => profitAndLoss(ctx.inputs.lines, monthRange(m)).income;
  const [spendPrev, spendCur, revPrev, revCur] = [
    spend(prevMonth),
    spend(month),
    revenue(prevMonth),
    revenue(month),
  ];
  const spendGrowth = percentBp(spendCur - spendPrev, spendPrev);
  const revGrowth =
    revPrev === 0 ? (revCur === 0 ? 0 : null) : percentBp(revCur - revPrev, revPrev);
  const spendGrew =
    spendGrowth !== null &&
    spendGrowth >= THRESHOLDS.saasGrowthBp &&
    spendCur - spendPrev >= THRESHOLDS.saasMinIncrease;
  const revenueFlat = revGrowth !== null && revGrowth <= THRESHOLDS.revenueFlatMaxGrowthBp;
  if (!spendGrew || !revenueFlat) return [];
  return [
    {
      ruleId: id,
      severity: "info",
      title: "Software subscriptions are growing but revenue is not",
      body:
        `Software & SaaS went from ${money(spendPrev)} to ${money(spendCur)} in ${monthLabel(month)} while revenue ` +
        `stayed flat at ${money(revCur)}. List every tool you pay for, cancel the ones nobody used this month, ` +
        `and switch annual plans only for tools you are sure to keep.`,
      metrics: {
        saasPrevious: spendPrev,
        saasCurrent: spendCur,
        revenuePrevious: revPrev,
        revenueCurrent: revCur,
        saasGrowthBp: spendGrowth,
      },
      dedupeKey: `${id}:${month}`,
    },
  ];
});

// 8. Popular free video that does not send people to the site ----------------------------------
export const lowClickVideoRule = defineRule("low_click_video", (ctx, id) => {
  const window = last30d(ctx.inputs.asOf);
  const free = new Set(ctx.inputs.content.filter((c) => c.kind === "free").map((c) => c.id));
  const totals = new Map<string, { views: number; clicks: number }>();
  for (const m of ctx.inputs.contentMetrics) {
    if (!free.has(m.contentId) || m.date < window.start || m.date > window.end) continue;
    const t = totals.get(m.contentId) ?? { views: 0, clicks: 0 };
    t.views += m.views;
    t.clicks += m.siteClicks;
    totals.set(m.contentId, t);
  }
  // No click data at all (nothing tracks site clicks yet, or Studio imports never carry them):
  // every video would look like a 0% click rate, which is noise, not a finding.
  let totalClicks = 0;
  for (const t of totals.values()) totalClicks += t.clicks;
  if (totalClicks === 0) return [];
  const ranked = [...totals.entries()]
    .filter(([, t]) => t.views > 0)
    .sort((a, b) => b[1].views - a[1].views);
  if (ranked.length < THRESHOLDS.lowClickMinVideos) return [];
  const cutoffViews = ranked[Math.ceil(ranked.length / 4) - 1]![1].views;
  const month = asOfMonth(ctx);
  return ranked
    .filter(([, t]) => t.views >= cutoffViews && t.views >= THRESHOLDS.lowClickMinViews)
    .filter(([, t]) => (percentBp(t.clicks, t.views) ?? 0) < THRESHOLDS.lowClickRateBp)
    .map(([contentId, t]) => ({
      ruleId: id,
      severity: "info" as const,
      title: "A popular free video is not sending viewers to your site",
      body:
        `Video ${contentId} got ${formatIndianInt(t.views)} views in 30 days but only ${t.clicks} clicks to the site ` +
        `(${pct(percentBp(t.clicks, t.views) ?? 0)}). Add a clear call to action: put the link in the first line ` +
        `of the description and a pinned comment, and say it out loud in the video.`,
      metrics: { views: t.views, siteClicks: t.clicks, clickRateBp: percentBp(t.clicks, t.views) },
      dedupeKey: `${id}:${month}:${contentId}`,
    }));
});

// 9. Hours concentration -----------------------------------------------------------------------
export const hoursConcentrationRule = defineRule("hours_concentration", (ctx, id) => {
  const rows = ctx.memberHours;
  const total = rows.reduce((acc, r) => acc + r.hours, 0);
  if (rows.length < 2 || total <= 0) return [];
  const top = rows.reduce((best, r) => (r.hours > best.hours ? r : best));
  const shareBp = Math.round((top.hours / total) * 10_000);
  if (shareBp <= THRESHOLDS.hoursConcentrationBp) return [];
  return [
    {
      ruleId: id,
      severity: "info",
      title: `One partner is doing ${pct(shareBp)} of the logged work`,
      body:
        `Most of the work depends on a single person, which is a risk if they are unavailable or burn out. ` +
        `Pick one or two recurring tasks to hand to another partner or a contractor, and document how they are done.`,
      metrics: {
        topShareBp: shareBp,
        topHours: top.hours,
        totalHours: Math.round(total * 100) / 100,
      },
      dedupeKey: `${id}:${asOfMonth(ctx)}`,
    },
  ];
});

// 10. GST / TDS due soon -----------------------------------------------------------------------
export const complianceDueSoonRule = defineRule("compliance_due_soon", (ctx, id) => {
  return ctx.obligations
    .filter((o: Obligation) => o.category === "gst" || o.category === "tds")
    .map((o) => ({ o, days: daysBetween(ctx.inputs.asOf, o.dueDate) }))
    .filter(({ days }) => days >= 0 && days <= THRESHOLDS.complianceDueDays)
    .map(({ o, days }) => ({
      ruleId: id,
      severity: days <= 2 ? ("critical" as const) : ("warn" as const),
      title: `${o.title} is due ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`,
      body:
        `Due date: ${o.dueDate}. Late filing means fees and interest. Send your CA this month's sales and ` +
        `expense entries today, or file it yourself, and mark it done.`,
      metrics: { daysUntil: days },
      dedupeKey: `${id}:${o.id}`,
    }));
});

// 11. No revenue -------------------------------------------------------------------------------
export const noRevenueRule = defineRule("no_revenue_14d", (ctx, id) => {
  const { asOf, lines } = ctx.inputs;
  if (lines.length === 0) return [];
  const days = THRESHOLDS.noRevenueDays;
  const income = profitAndLoss(lines, { start: addDays(asOf, -(days - 1)), end: asOf }).income;
  if (income > 0) return [];
  return [
    {
      ruleId: id,
      severity: "warn",
      title: `No revenue recorded in the last ${days} days`,
      body:
        `Either sales have stopped or entries are missing. Check that Razorpay payments are syncing and ` +
        `that bank income is entered. If sales really are zero, run a promotion or send an email to your list this week.`,
      metrics: { revenueLast14d: income },
      dedupeKey: `${id}:${asOfMonth(ctx)}`,
    },
  ];
});

// 12. Razorpay unsettled -----------------------------------------------------------------------
export const razorpayUnsettledRule = defineRule("razorpay_unsettled", (ctx, id) => {
  const { asOf, lines } = ctx.inputs;
  const code = ACCOUNT_CODES.RAZORPAY_CLEARING;
  const cutoff = addDays(asOf, -(THRESHOLDS.razorpayUnsettledDays + 1)); // payments older than 7 days
  const atCutoff = balances(lines, cutoff).get(code) ?? 0;
  // Settlements since the cutoff pay out the oldest money first (FIFO).
  const settledSince = lines
    .filter((l) => l.accountCode === code && l.date > cutoff && l.date <= asOf)
    .reduce((acc, l) => acc + l.credit, 0);
  const stuck = Math.max(0, atCutoff - settledSince);
  if (stuck <= 0) return [];
  return [
    {
      ruleId: id,
      severity: "warn",
      title: `${money(stuck)} has been waiting at Razorpay for over a week`,
      body:
        `Razorpay normally settles within a few days. Open the Razorpay dashboard under Settlements, ` +
        `check for a held settlement or missing bank/KYC details, and contact their support if nothing is scheduled.`,
      metrics: { unsettled: stuck, olderThanDays: THRESHOLDS.razorpayUnsettledDays },
      dedupeKey: `${id}:${asOfMonth(ctx)}`,
    },
  ];
});

export const INSIGHT_RULES: readonly InsightRule[] = [
  runwayRule,
  netLossStreakRule,
  costSpikeRule,
  highChurnRule,
  lowLtvToCacRule,
  productLossRule,
  saasCreepRule,
  lowClickVideoRule,
  hoursConcentrationRule,
  complianceDueSoonRule,
  noRevenueRule,
  razorpayUnsettledRule,
];

const SEVERITY_ORDER: Record<InsightSeverity, number> = { critical: 0, warn: 1, info: 2 };

/**
 * Run every rule. Output is sorted most severe first (stable within a severity) and
 * de-duplicated by `dedupeKey`.
 */
export function runRules(
  ctx: RuleContext,
  rules: readonly InsightRule[] = INSIGHT_RULES,
): InsightDraft[] {
  const seen = new Set<string>();
  const drafts: InsightDraft[] = [];
  for (const rule of rules) {
    for (const d of rule.evaluate(ctx)) {
      if (seen.has(d.dedupeKey)) continue;
      seen.add(d.dedupeKey);
      drafts.push(d);
    }
  }
  return drafts
    .map((d, i) => ({ d, i }))
    .sort((a, b) => SEVERITY_ORDER[a.d.severity] - SEVERITY_ORDER[b.d.severity] || a.i - b.i)
    .map(({ d }) => d);
}
