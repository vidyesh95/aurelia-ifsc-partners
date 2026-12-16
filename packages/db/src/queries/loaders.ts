/**
 * Loaders that turn database rows into the inputs core expects (`KpiInputs`, `RuleContext`,
 * contributions) and a one-call dashboard. Date filtering always happens in SQL.
 */
import {
  ACCOUNT_CODES,
  addDays,
  addMonths,
  computeKpis,
  expensesByGroup,
  fyMonths,
  fyOf,
  fyRange,
  inRange,
  KPI_DEFINITIONS,
  last30d,
  lastFullMonths,
  memberContributions,
  monthKey,
  monthLabel,
  monthlyPnl,
  monthRange,
  monthsBetween,
  subscriptionWindows,
  upcomingObligations,
  type ContentInput as CoreContentInput,
  type ContentRevenue,
  type ContributionContent,
  type ContributionTask,
  type CostGrowthRow,
  type DateRange,
  type ExpenseGroupRow,
  type KpiDefinition,
  type KpiInputs,
  type LedgerLine,
  type Kpis,
  type MemberContribution,
  type MonthlyPnlRow,
  type RuleContext,
  type ScoreWeights,
  type SubscriptionAggregates,
} from "@aurelia/core";
import { and, eq, gte, inArray, isNotNull, lt, lte, ne, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "../client.ts";
import {
  accounts,
  content,
  contentMetricsDaily,
  journalLines,
  members,
  products,
  subscriptions,
  tasks,
  workLogs,
  type Insight,
} from "../schema.ts";
import {
  getLedgerLines,
  getMonthlyLedgerLines,
  getSettings,
  listAccounts,
  toAccountDef,
  type LedgerLinesOptions,
} from "./finance.ts";
import { listIdeas, listInsights } from "./insights.ts";
import { assertDate, istStartUtc, toIstDate } from "./util.ts";
import { listTasks, type TaskListItem } from "./work.ts";

/** IST calendar date of a stored date or UTC timestamp, in SQL (mirrors `toIstDate`). */
const istDateSql = (value: SQL | AnySQLiteColumn): SQL => sql`date(${value}, '+330 minutes')`;

const count = (cond: SQL): SQL =>
  sql<number>`coalesce(sum(case when ${cond} then 1 else 0 end), 0)`;

/**
 * Subscription counts for `computeKpis`, aggregated in SQL (one row back instead of every
 * subscriber). Windows come from core's `subscriptionWindows`, and the definitions are those of
 * core's `aggregateSubscriptions`; loaders.test.ts proves the two agree.
 */
export async function loadSubscriptionAggregates(
  db: Db,
  asOf: string,
): Promise<SubscriptionAggregates> {
  assertDate(asOf, "asOf");
  const { window30, baseline, cacRange } = subscriptionWindows(asOf);
  const s = subscriptions;
  const started = istDateSql(sql`coalesce(${s.startedAt}, ${s.createdAt})`);
  const cancelled = istDateSql(s.cancelledAt);
  const hasCancelDate = sql`${s.cancelledAt} is not null and ${s.cancelledAt} <> ''`;
  const liveAtBaseline = sql`(${started} <= ${baseline} and (case when ${hasCancelDate} then ${cancelled} > ${baseline} else ${s.status} <> 'cancelled' end))`;
  const between = (expr: SQL, r: DateRange): SQL =>
    sql`(${expr} >= ${r.start} and ${expr} <= ${r.end})`;
  const row = await db
    .select({
      activeCount: count(sql`${s.status} = 'active'`),
      activeMrr: sql<number>`coalesce(sum(case when ${s.status} = 'active' then ${s.mrrPaise} else 0 end), 0)`,
      atRisk: count(liveAtBaseline),
      churned30: count(
        sql`${liveAtBaseline} and ${hasCancelDate} and ${between(cancelled, window30)}`,
      ),
      newLast3m: count(between(started, cacRange)),
      new30: count(between(started, window30)),
    })
    .from(s)
    .where(ne(s.status, "pending"))
    .get();
  return {
    activeCount: Number(row?.activeCount ?? 0),
    activeMrr: Number(row?.activeMrr ?? 0),
    atRisk: Number(row?.atRisk ?? 0),
    churned30: Number(row?.churned30 ?? 0),
    newLast3m: Number(row?.newLast3m ?? 0),
    new30: Number(row?.new30 ?? 0),
  };
}

/**
 * Everything `computeKpis` and the insight rules need, as of `asOf` (inclusive):
 * - ledger lines dated <= asOf (balances are cumulative, so no lower bound);
 * - subscription counts, aggregated in SQL (`subscriptionAggregates`; `subscriptions` is empty);
 * - content metrics for the last 30 days, summed per content item in SQL (one row per item,
 *   dated `asOf`; the only window core uses);
 * - all content (id, kind, publish date);
 * - work-log minutes since the start of the FY, summed per member in SQL (one row per member,
 *   dated `asOf`).
 */
export async function loadKpiInputs(
  db: Db,
  asOf: string,
  opts: LedgerLinesOptions = {},
): Promise<KpiInputs> {
  assertDate(asOf, "asOf");
  const fyStart = fyRange(fyOf(asOf)).start;
  const window = last30d(asOf);
  const [lines, subscriptionAggregates, contentMetrics, contentRows, workLogRows] =
    await Promise.all([
      getLedgerLines(db, { end: asOf }, opts),
      loadSubscriptionAggregates(db, asOf),
      db
        .select({
          contentId: contentMetricsDaily.contentId,
          views: sql<number>`coalesce(sum(${contentMetricsDaily.views}), 0)`,
          siteClicks: sql<number>`coalesce(sum(${contentMetricsDaily.siteClicks}), 0)`,
        })
        .from(contentMetricsDaily)
        .where(
          and(gte(contentMetricsDaily.date, window.start), lte(contentMetricsDaily.date, asOf)),
        )
        .groupBy(contentMetricsDaily.contentId),
      db
        .select({ id: content.id, kind: content.kind, publishedAt: content.publishedAt })
        .from(content),
      db
        .select({ memberId: workLogs.memberId, minutes: sql<number>`sum(${workLogs.minutes})` })
        .from(workLogs)
        .where(and(gte(workLogs.date, fyStart), lte(workLogs.date, asOf)))
        .groupBy(workLogs.memberId),
    ]);
  const coreContent: CoreContentInput[] = contentRows.map((c) => ({
    id: c.id,
    kind: c.kind,
    publishedAt: c.publishedAt ? toIstDate(c.publishedAt) : null,
  }));
  return {
    lines,
    asOf,
    subscriptions: [],
    subscriptionAggregates,
    contentMetrics: contentMetrics.map((m) => ({
      contentId: m.contentId,
      date: asOf,
      views: Number(m.views),
      siteClicks: Number(m.siteClicks),
    })),
    content: coreContent,
    workLogs: workLogRows.map((w) => ({
      memberId: w.memberId,
      date: asOf,
      minutes: Number(w.minutes),
    })),
  };
}

/** Hours logged per member over the last 30 days (aggregated in SQL). */
async function loadMemberHours(
  db: Db,
  asOf: string,
): Promise<Array<{ memberId: string; hours: number }>> {
  const window = last30d(asOf);
  const rows = await db
    .select({ memberId: workLogs.memberId, minutes: sql<number>`sum(${workLogs.minutes})` })
    .from(workLogs)
    .where(and(gte(workLogs.date, window.start), lte(workLogs.date, asOf)))
    .groupBy(workLogs.memberId);
  return rows.map((r) => ({
    memberId: r.memberId,
    hours: Math.round((Number(r.minutes) / 60) * 100) / 100,
  }));
}

/** Context for `runRules(ctx)`: KPIs, inputs, obligations (per settings), hours, products. */
export async function loadRuleContext(
  db: Db,
  asOf: string,
  opts: LedgerLinesOptions = {},
): Promise<RuleContext> {
  const [inputs, accountRows, settings, memberHours, productRows] = await Promise.all([
    loadKpiInputs(db, asOf, opts),
    listAccounts(db, { includeInactive: true }),
    getSettings(db),
    loadMemberHours(db, asOf),
    db.select({ id: products.id, name: products.name }).from(products),
  ]);
  const kpis = computeKpis(inputs, accountRows.map(toAccountDef));
  const obligations = upcomingObligations(asOf, {
    gstRegistered: settings.gstRegistered,
    gstFiling: settings.gstFiling,
  });
  return { kpis, inputs, obligations, memberHours, products: productRows };
}

export interface Dashboard {
  asOf: string;
  fy: string;
  kpis: Kpis;
  /** One row per month of the financial year (April first), zeros where nothing happened. */
  monthly: MonthlyPnlRow[];
  /** Expense groups for the whole FY, largest first. */
  expensesByGroup: ExpenseGroupRow[];
  /** Up to 5 open (new/acked) insights, most severe first, newest first within a severity. */
  topInsights: Insight[];
  /** Open tasks that are overdue or due within 7 days of `asOf`. */
  focusTasks: TaskListItem[];
}

/**
 * KPI inputs for the dashboard with every table pre-aggregated in SQL (Workers free plan: 10 ms
 * CPU). `computeKpis` only needs month-level P&L, a cash balance, a click total, a published
 * count and a minutes total, so it gets a few dozen rows instead of every ledger line, content
 * metric row, content row and work log. Results are identical to `loadKpiInputs`; this is
 * proven against it in loaders.test.ts.
 *
 * Content metrics, content and work logs are collapsed to a single synthetic row each; their ids
 * carry no meaning.
 */
async function loadDashboardKpiInputs(db: Db, fy: string, asOf: string): Promise<KpiInputs> {
  const fyStart = fyRange(fyOf(asOf)).start;
  const window = last30d(asOf);
  const burnStart = monthRange(lastFullMonths(asOf, 3)[0]!).start;
  const from = [fyRange(fy).start, fyStart, burnStart].reduce((a, b) => (a < b ? a : b));
  const [lines, subs, clicks, published, minutes] = await Promise.all([
    getMonthlyLedgerLines(db, { from, asOf }),
    loadSubscriptionAggregates(db, asOf),
    db
      .select({
        views: sql<number>`coalesce(sum(${contentMetricsDaily.views}), 0)`,
        siteClicks: sql<number>`coalesce(sum(${contentMetricsDaily.siteClicks}), 0)`,
      })
      .from(contentMetricsDaily)
      .where(and(gte(contentMetricsDaily.date, window.start), lte(contentMetricsDaily.date, asOf)))
      .get(),
    // `published_at` may be a plain date or a UTC timestamp, so fetch a day of slack either side
    // (indexed) and settle the IST date in JS.
    db
      .select({ publishedAt: content.publishedAt })
      .from(content)
      .where(
        and(
          gte(content.publishedAt, addDays(fyStart, -1)),
          lt(content.publishedAt, addDays(asOf, 2)),
        ),
      ),
    db
      .select({ minutes: sql<number>`coalesce(sum(${workLogs.minutes}), 0)` })
      .from(workLogs)
      .where(and(gte(workLogs.date, fyStart), lte(workLogs.date, asOf)))
      .get(),
  ]);
  const fytd = { start: fyStart, end: asOf };
  const publishedDates = published
    .map((c) => toIstDate(c.publishedAt!))
    .filter((d) => inRange(d, fytd));
  return {
    lines,
    asOf,
    subscriptions: [],
    subscriptionAggregates: subs,
    contentMetrics: [
      {
        contentId: "aggregate",
        date: asOf,
        views: Number(clicks?.views ?? 0),
        siteClicks: Number(clicks?.siteClicks ?? 0),
      },
    ],
    content: publishedDates.map((publishedAt, i) => ({
      id: `published-${i}`,
      kind: "free" as const,
      publishedAt,
    })),
    workLogs: [{ memberId: "aggregate", date: asOf, minutes: Number(minutes?.minutes ?? 0) }],
  };
}

/**
 * KPIs as of `asOf` using the same SQL-aggregated inputs as the dashboard (a handful of rows,
 * about 6 queries). Equal to `computeKpis(await loadKpiInputs(db, asOf))`.
 */
export async function loadKpis(db: Db, asOf: string): Promise<Kpis> {
  assertDate(asOf, "asOf");
  const [inputs, accountRows] = await Promise.all([
    loadDashboardKpiInputs(db, fyOf(asOf), asOf),
    listAccounts(db, { includeInactive: true }),
  ]);
  return computeKpis(inputs, accountRows.map(toAccountDef));
}

export async function loadDashboard(db: Db, fy: string, asOf: string): Promise<Dashboard> {
  assertDate(asOf, "asOf");
  const months = fyMonths(fy);
  const range = fyRange(fy);
  const [inputs, accountRows, topInsights, focusTasks] = await Promise.all([
    loadDashboardKpiInputs(db, fy, asOf),
    listAccounts(db, { includeInactive: true }),
    listInsights(db, { status: "open", limit: 5 }),
    listTasks(db, { open: true, dueOnOrBefore: addDays(asOf, 7), limit: 50 }),
  ]);
  const kpis = computeKpis(inputs, accountRows.map(toAccountDef));
  return {
    asOf,
    fy,
    kpis,
    monthly: monthlyPnl(inputs.lines, months),
    expensesByGroup: expensesByGroup(inputs.lines, range),
    topInsights,
    focusTasks,
  };
}

/**
 * Spread each product's income over the content published for it. A sale on day `d` is shared
 * equally by every item of that product published on or before `d`. This is computed per
 * product in one pass instead of expanding every sale-day into one row per video:
 *
 * - bucket each day's amount by `k`, the number of items already published that day;
 * - item `i` (in publish order) receives `sum over k >= i of bucket[k] / k`, a running suffix sum;
 * - fractional paise are settled with largest remainder, so each product's attributed total is
 *   exactly the income that had at least one item to credit.
 *
 * Cost is O(sales + items) per product (the old expansion was sales x items), and the rows
 * returned are one per item with revenue. The only difference from splitting day by day is where
 * stray paise land (sub-rupee rounding), which is tested against the day-by-day reference.
 */
export function attributeContentRevenue(
  sales: ReadonlyArray<{ productId: string; date: string; amount: number }>,
  publications: ReadonlyArray<{ id: string; productId: string; publishedAt: string }>,
): ContentRevenue[] {
  const itemsByProduct = new Map<string, Array<{ id: string; publishedAt: string }>>();
  for (const c of publications) {
    const list = itemsByProduct.get(c.productId) ?? [];
    list.push({ id: c.id, publishedAt: c.publishedAt });
    itemsByProduct.set(c.productId, list);
  }
  const salesByProduct = new Map<string, Array<{ date: string; amount: number }>>();
  for (const r of sales) {
    if (r.amount === 0) continue;
    const list = salesByProduct.get(r.productId) ?? [];
    list.push({ date: r.date, amount: r.amount });
    salesByProduct.set(r.productId, list);
  }
  const out: ContentRevenue[] = [];
  for (const [productId, items] of itemsByProduct) {
    const productSales = salesByProduct.get(productId);
    if (!productSales) continue;
    items.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id));
    const n = items.length;
    // byCount[k] = income from days on which exactly the first k items were published.
    const byCount = Array.from({ length: n + 1 }, () => 0);
    let total = 0;
    let k = 0;
    productSales.sort((a, b) => a.date.localeCompare(b.date));
    for (const sale of productSales) {
      while (k < n && items[k]!.publishedAt <= sale.date) k++;
      if (k === 0) continue;
      byCount[k]! += sale.amount;
      total += sale.amount;
    }
    if (byCount.every((v) => v === 0)) continue;
    const exact = Array.from({ length: n }, () => 0);
    let running = 0;
    for (let i = n; i >= 1; i--) {
      running += byCount[i]! / i;
      exact[i - 1] = Math.round(running * 1e6) / 1e6;
    }
    const floors = exact.map(Math.floor);
    let leftover = total - floors.reduce((acc, v) => acc + v, 0);
    const byFraction = exact
      .map((v, i) => ({ i, frac: v - floors[i]! }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const { i } of byFraction) {
      if (leftover <= 0) break;
      floors[i]! += 1;
      leftover--;
    }
    items.forEach((item, i) => {
      if (floors[i] !== 0) out.push({ contentId: item.id, amount: floors[i]! });
    });
  }
  return out;
}

export interface LoadContributionsOptions {
  /** Include a 0-100 informational `weightedScore` per member. Never use for payouts. */
  weights?: ScoreWeights;
  /** Default: active members only. */
  includeInactive?: boolean;
}

/**
 * Per-member contribution summary for `range` via core `memberContributions`.
 * Content revenue is attributed by splitting each product's income (per day) equally across
 * the content already published for that product on that day.
 */
export async function loadContributions(
  db: Db,
  range: DateRange,
  opts: LoadContributionsOptions = {},
): Promise<MemberContribution[]> {
  assertDate(range.start, "range.start");
  assertDate(range.end, "range.end");
  const memberQuery = db
    .select({ id: members.id, name: members.name, profitShareBp: members.profitShareBp })
    .from(members);
  // completed_at is a UTC timestamp; the range is in IST calendar days.
  const startUtc = istStartUtc(range.start);
  const endUtc = istStartUtc(addDays(range.end, 1));

  const [memberRows, logRows, doneRows, contentRows, lineRows, revenueRows] = await Promise.all([
    opts.includeInactive ? memberQuery : memberQuery.where(eq(members.active, true)),
    // Core only sums minutes per member inside the range, so sum in SQL.
    db
      .select({ memberId: workLogs.memberId, minutes: sql<number>`sum(${workLogs.minutes})` })
      .from(workLogs)
      .where(and(gte(workLogs.date, range.start), lte(workLogs.date, range.end)))
      .groupBy(workLogs.memberId),
    db
      .select({
        id: tasks.id,
        assigneeId: tasks.assigneeId,
        impact: tasks.impact,
        completedAt: tasks.completedAt,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.status, "done"),
          isNotNull(tasks.assigneeId),
          gte(tasks.completedAt, startUtc),
          lt(tasks.completedAt, endUtc),
        ),
      ),
    db
      .select({
        id: content.id,
        kind: content.kind,
        productId: content.productId,
        publishedAt: content.publishedAt,
        creatorId: content.creatorId,
        editorId: content.editorId,
      })
      .from(content)
      .where(isNotNull(content.publishedAt)),
    // Core only reads two partner accounts here, and only needs "inside the range" vs "before the
    // end of it", so the member sub-ledger is collapsed to <= 4 rows per member.
    db
      .select({
        memberId: journalLines.memberId,
        accountCode: accounts.code,
        accountType: accounts.type,
        group: accounts.groupName,
        inRange: sql<number>`${journalLines.date} >= ${range.start}`,
        debit: sql<number>`sum(${journalLines.debitPaise})`,
        credit: sql<number>`sum(${journalLines.creditPaise})`,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(
        and(
          isNotNull(journalLines.memberId),
          lte(journalLines.date, range.end),
          inArray(accounts.code, [
            ACCOUNT_CODES.PARTNER_CAPITAL,
            ACCOUNT_CODES.REIMBURSEMENTS_PAYABLE,
          ]),
        ),
      )
      .groupBy(
        journalLines.memberId,
        accounts.code,
        accounts.type,
        accounts.groupName,
        sql`${journalLines.date} >= ${range.start}`,
      ),
    db
      .select({
        productId: journalLines.productId,
        date: journalLines.date,
        amount: sql<number>`sum(${journalLines.creditPaise} - ${journalLines.debitPaise})`,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(
        and(
          eq(accounts.type, "income"),
          isNotNull(journalLines.productId),
          gte(journalLines.date, range.start),
          lte(journalLines.date, range.end),
        ),
      )
      .groupBy(journalLines.productId, journalLines.date),
  ]);

  const coreTasks: ContributionTask[] = doneRows.map((t) => ({
    id: t.id,
    assigneeId: t.assigneeId!,
    status: "done",
    impact: t.impact,
    completedAt: t.completedAt ? toIstDate(t.completedAt) : null,
  }));
  const coreContent: ContributionContent[] = contentRows.map((c) => ({
    id: c.id,
    kind: c.kind,
    publishedAt: toIstDate(c.publishedAt!),
    creatorId: c.creatorId,
    editorId: c.editorId,
  }));

  const contentRevenue = attributeContentRevenue(
    revenueRows.map((r) => ({ productId: r.productId!, date: r.date, amount: Number(r.amount) })),
    contentRows.flatMap((c, i) =>
      c.productId
        ? [{ id: c.id, productId: c.productId, publishedAt: coreContent[i]!.publishedAt! }]
        : [],
    ),
  );

  const lines: LedgerLine[] = lineRows.map((r) => ({
    entryId: "aggregate",
    // Any date inside the range, or a day before it, is equivalent for core.
    date:
      Number(r.inRange) === 1
        ? range.end
        : [addDays(range.start, -1), range.end].reduce((a, b) => (a < b ? a : b)),
    accountCode: r.accountCode,
    accountType: r.accountType,
    group: r.group,
    debit: Number(r.debit),
    credit: Number(r.credit),
    memberId: r.memberId,
  }));

  return memberContributions({
    members: memberRows,
    workLogs: logRows.map((w) => ({
      memberId: w.memberId,
      date: range.start,
      minutes: Number(w.minutes),
    })),
    tasks: coreTasks,
    content: coreContent,
    contentRevenue,
    lines,
    range,
    ...(opts.weights ? { weights: opts.weights } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// AI / `/insights` digest payload (aggregates only)
// ---------------------------------------------------------------------------------------------

/**
 * Aggregates for the weekly AI digest and the ops `/insights` command. Contains NO member names,
 * emails, customer data or Razorpay ids: only KPI numbers, monthly totals, counts, and titles of
 * ideas/insights (scrubbed of emails, Razorpay ids and member names). Money is in rupees.
 */
export interface DigestPayload {
  asOf: string;
  currency: "INR";
  note: string;
  kpis: Record<string, { label: string; unit: string; value: number | null }>;
  costGrowthByGroup: Array<{
    group: string;
    lastMonthRupees: number;
    previousMonthRupees: number;
    growthPercent: number | null;
  }>;
  /** Last 6 months including the current (partial) one, oldest first. */
  monthly: Array<{
    month: string;
    incomeRupees: number;
    expensesRupees: number;
    netRupees: number;
    partialMonth: boolean;
  }>;
  content: {
    publishedByKind: Record<"free" | "premium", number>;
    last30Days: {
      views: number;
      siteClicks: number;
      byKind: Record<"free" | "premium", { views: number; siteClicks: number }>;
    };
  };
  /** Open ideas (suggested/backlog/testing), highest score first. */
  openIdeas: Array<{ title: string; status: string; category: string; score: number | null }>;
  /** Open (new/acked) insights, most severe first. */
  openInsights: Array<{ title: string; severity: string; source: string }>;
}

const OPEN_IDEA_STATUSES: readonly string[] = ["suggested", "backlog", "testing"];
const rupeesOf = (paise: number): number => Math.round(paise) / 100;
const round2 = (n: number): number => Math.round(n * 100) / 100;

const UNIT_LABEL: Record<KpiDefinition["unit"], string> = {
  paise: "rupees",
  bp: "percent",
  months: "months",
  count: "count",
  ratio: "ratio",
};

function digestKpiValue(unit: KpiDefinition["unit"], value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (unit === "paise") return rupeesOf(value);
  if (unit === "bp") return round2(value / 100);
  return round2(value);
}

const EMAIL_RE = /[^\s@]+@[^\s@]+/g;
const RAZORPAY_ID_RE = /\b(?:pay|rfnd|setl|sub|plan|order|inv|cust|acc)_[A-Za-z0-9]{6,}\b/g;

/** Strip anything personal from a human-typed title before it leaves the system. */
export function scrubDigestText(text: string, memberNames: readonly string[]): string {
  let out = text.replace(EMAIL_RE, "[removed]").replace(RAZORPAY_ID_RE, "[id]");
  for (const name of memberNames) {
    const trimmed = name.trim();
    if (trimmed.length < 3) continue;
    out = out.replace(
      new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      "[team member]",
    );
  }
  return out.replace(/\s+/g, " ").trim().slice(0, 140);
}

function digestCostGrowth(rows: readonly CostGrowthRow[]): DigestPayload["costGrowthByGroup"] {
  return rows.map((r) => ({
    group: r.group,
    lastMonthRupees: rupeesOf(r.current),
    previousMonthRupees: rupeesOf(r.previous),
    growthPercent: r.growthBp === null ? null : round2(r.growthBp / 100),
  }));
}

function digestContent(ctx: RuleContext): DigestPayload["content"] {
  const kindOf = new Map(ctx.inputs.content.map((c) => [c.id, c.kind]));
  const publishedByKind = { free: 0, premium: 0 };
  for (const c of ctx.inputs.content) if (c.publishedAt) publishedByKind[c.kind]++;
  const byKind = { free: { views: 0, siteClicks: 0 }, premium: { views: 0, siteClicks: 0 } };
  for (const m of ctx.inputs.contentMetrics) {
    const kind = kindOf.get(m.contentId);
    if (!kind) continue;
    byKind[kind].views += m.views;
    byKind[kind].siteClicks += m.siteClicks;
  }
  return {
    publishedByKind,
    last30Days: {
      views: byKind.free.views + byKind.premium.views,
      siteClicks: byKind.free.siteClicks + byKind.premium.siteClicks,
      byKind,
    },
  };
}

export async function loadDigestPayload(db: Db, asOf: string): Promise<DigestPayload> {
  assertDate(asOf, "asOf");
  const [ctx, ideaRows, insightRows, memberRows] = await Promise.all([
    loadRuleContext(db, asOf, { aggregate: true }),
    listIdeas(db, { limit: 100 }),
    listInsights(db, { status: "open", limit: 50 }),
    db.select({ name: members.name }).from(members),
  ]);
  const names = memberRows.map((m) => m.name);
  const scrub = (t: string): string => scrubDigestText(t, names);

  const kpis: DigestPayload["kpis"] = {};
  for (const def of KPI_DEFINITIONS) {
    const raw = ctx.kpis[def.id];
    if (raw !== null && typeof raw !== "number") continue; // arrays (cost growth) go separately
    kpis[def.id] = {
      label: def.label,
      unit: UNIT_LABEL[def.unit],
      value: digestKpiValue(def.unit, raw),
    };
  }

  const current = monthKey(asOf);
  const monthly = monthlyPnl(ctx.inputs.lines, monthsBetween(addMonths(current, -5), current)).map(
    (row) => ({
      month: monthLabel(row.month),
      incomeRupees: rupeesOf(row.income),
      expensesRupees: rupeesOf(row.expenses),
      netRupees: rupeesOf(row.net),
      partialMonth: row.month === current,
    }),
  );

  return {
    asOf,
    currency: "INR",
    note: "All money is in rupees. Aggregates only; the current month is partial.",
    kpis,
    costGrowthByGroup: digestCostGrowth(ctx.kpis.costGrowthByGroupMoM),
    monthly,
    content: digestContent(ctx),
    openIdeas: ideaRows
      .filter((i) => OPEN_IDEA_STATUSES.includes(i.status))
      .slice(0, 15)
      .map((i) => ({
        title: scrub(i.title),
        status: i.status,
        category: i.category,
        score: i.score,
      })),
    openInsights: insightRows.slice(0, 15).map((i) => ({
      title: scrub(i.title),
      severity: i.severity,
      source: i.source,
    })),
  };
}
