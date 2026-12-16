/**
 * Typed data-access layer. Every page reads data through this module.
 *
 * SECURITY: each function authorizes the caller itself with `requireMember()`. Layouts and pages
 * render in parallel and server actions are public endpoints, so the data layer is the last line
 * of defence. Never read business data without it. Throws `AuthError` when denied.
 * Finance reads require `partner`; everything else is readable by any member.
 *
 * CPU BUDGET (Workers free plan, 10 ms): aggregation stays in SQL or in the db loaders, KPIs are
 * computed once per request, and only chart series (never raw ledger lines) go to the client.
 */
import {
  addDays,
  fyOf,
  fyRange,
  fyMonths,
  last30d,
  monthKey,
  todayIST,
  type Kpis,
} from "@aurelia/core";
import {
  countProducts,
  getSettings,
  listAccounts,
  listBudgets,
  listContentWithMetrics,
  listEntries,
  listIdeas,
  listInsights,
  listMembers,
  listProducts,
  listProjects,
  listTasks,
  listWorkLogs,
  loadContributions,
  loadDashboard,
  schema,
  type Db,
  type EntryView,
  type TaskListItem,
} from "@aurelia/db";
import { inArray } from "drizzle-orm";
import { requireMember } from "./auth";
import { getDb } from "./db";
import { hasRole } from "./auth-core";
import { loadWorkContributions, toTeamMemberView, type ContributionRow } from "./contributions";
import { monthRange, type FyLabel } from "./format";
import { previousMonthRow } from "./previous-month";
import { KPI_TILES, kpiDefinition, kpiDisplayValue } from "./kpis";
import { balancesReport, budgetReport, gstReport, pnlReport } from "./services/reports";
import type {
  CategoryTotal,
  Dashboard,
  DataSource,
  InsightView,
  KpiId,
  KpiValue,
  OnboardingStep,
  Severity,
  TaskView,
  TrendPoint,
} from "./types";

export const PAGE_SIZE = 50;

/** Which backend serves the data. Drives the shell data-source chip. */
export function getDataSource(): DataSource {
  return "d1";
}

/** The FY containing today (IST). */
export function currentFy(): FyLabel {
  return fyOf(todayIST());
}

const SEVERITY_MAP: Record<string, Severity> = {
  critical: "critical",
  warn: "warning",
  info: "info",
};

export function toInsightView(i: {
  id: string;
  severity: string;
  title: string;
  body: string;
  metrics: unknown;
  status: InsightView["status"];
  source: string;
  createdAt: string;
}): InsightView {
  return {
    id: i.id,
    severity: SEVERITY_MAP[i.severity] ?? "info",
    title: i.title,
    body: i.body,
    metrics: (i.metrics as InsightView["metrics"]) ?? null,
    status: i.status,
    source: i.source === "rule" ? "rule" : "ai",
    createdAt: i.createdAt,
  };
}

export function toTaskView(t: TaskListItem, today: string): TaskView {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    assigneeId: t.assigneeId,
    assigneeName: t.assigneeName,
    projectName: t.projectName,
    status: t.status,
    priority: t.priority,
    impact: t.impact,
    dueOn: t.dueOn,
    estimateMinutes: t.estimateMinutes,
    recurrence: t.recurrence,
    createdBy: t.createdBy,
    overdue: t.status !== "done" && t.dueOn !== null && t.dueOn < today,
  };
}

// -- dashboard --------------------------------------------------------------------------------

async function snapshotsNear(
  db: Db,
  target: string,
): Promise<{ date: string; values: Record<string, number | null> } | null> {
  const start = addDays(target, -3);
  const dates: string[] = [];
  for (let d = start; d <= target; d = addDays(d, 1)) dates.push(d);
  const rows = await db
    .select({
      date: schema.kpiSnapshots.date,
      metric: schema.kpiSnapshots.metric,
      value: schema.kpiSnapshots.value,
    })
    .from(schema.kpiSnapshots)
    .where(inArray(schema.kpiSnapshots.date, dates));
  if (rows.length === 0) return null;
  const latest = rows.reduce((m, r) => (r.date > m ? r.date : m), "");
  return {
    date: latest,
    values: Object.fromEntries(
      rows.filter((r) => r.date === latest).map((r) => [r.metric, r.value]),
    ),
  };
}

function monthName(key: string): string {
  return new Date(`${key}-01T00:00:00Z`).toLocaleString("en-IN", {
    month: "short",
    timeZone: "UTC",
  });
}

export async function getDashboard(fy: FyLabel): Promise<Dashboard> {
  const viewer = await requireMember("viewer");
  const db = getDb();
  const today = todayIST();
  const range = fyRange(fy);
  const asOf = today < range.start ? range.start : today > range.end ? range.end : today;

  if (viewer.role !== "partner" && viewer.role !== "owner") {
    // Financial figures are partner-only; members and viewers get insights and their tasks.
    const [insights, tasks] = await Promise.all([
      // Team audience: only finance-free insights, without their metrics.
      listInsights(db, { status: "open", limit: 5, audience: "team" }),
      listTasks(db, { open: true, dueOnOrBefore: addDays(asOf, 7), limit: 50 }),
    ]);
    return {
      fy,
      asOf,
      source: getDataSource(),
      financeVisible: false,
      kpis: [],
      trend: [],
      expensesByGroup: [],
      topInsights: insights.map(toInsightView),
      weekFocus: tasks.map((t) => toTaskView(t, today)),
      onboarding: null,
    };
  }

  const dash = await loadDashboard(db, fy, asOf);
  const k: Kpis = dash.kpis;
  const asOfMonth = monthKey(asOf);

  const trend: TrendPoint[] = dash.monthly.map((m) =>
    m.month > asOfMonth
      ? { month: m.month, revenue: null, expenses: null, net: null }
      : { month: m.month, revenue: m.income, expenses: m.expenses, net: m.net },
  );

  // Comparison values: previous full month from the P&L already loaded; everything else from
  // the daily KPI snapshots (one cheap indexed query). No second KPI computation.
  // For April the previous month is the previous FY's March, so it is not in `dash.monthly`.
  const snapDate = addDays(asOf, -30);
  const [{ month: prevMonth, row: prevRow }, snap] = await Promise.all([
    previousMonthRow(db, dash.monthly, asOfMonth),
    snapshotsNear(db, snapDate),
  ]);
  const monthPrev: Record<string, number | null> = prevRow
    ? { revenueMtd: prevRow.income, expensesMtd: prevRow.expenses, netMtd: prevRow.net }
    : {};

  const kpis: KpiValue[] = (Object.keys(KPI_TILES) as KpiId[]).map((id) => {
    const spec = KPI_TILES[id];
    const def = kpiDefinition(id);
    let previous: number | null = null;
    let comparedTo = "no earlier data";
    if (spec.period === "month") {
      const v = monthPrev[spec.core];
      if (v !== undefined) {
        previous = v;
        comparedTo = `${monthName(prevMonth)} (full month)`;
      }
    } else if (snap) {
      const v = snap.values[spec.core as string];
      if (v !== undefined && v !== null) {
        previous = def.unit === "percent" ? v / 100 : v;
        comparedTo = `snapshot of ${snap.date}`;
      }
    }
    return {
      id,
      value: kpiDisplayValue(spec.core, k),
      previous,
      comparedTo,
      goodDirection: spec.goodDirection,
    };
  });

  const empty = k.cash === 0 && dash.monthly.every((m) => m.income === 0 && m.expenses === 0);
  return {
    fy,
    asOf,
    source: getDataSource(),
    financeVisible: true,
    kpis,
    trend,
    expensesByGroup: dash.expensesByGroup.map((g): CategoryTotal => ({
      group: g.group,
      amount: g.amount,
    })),
    topInsights: dash.topInsights.map(toInsightView),
    weekFocus: dash.focusTasks.map((t) => toTaskView(t, today)),
    onboarding: empty ? await onboardingSteps(db) : null,
  };
}

async function onboardingSteps(db: Db): Promise<OnboardingStep[]> {
  const [members, settings, productCount] = await Promise.all([
    listMembers(db),
    getSettings(db),
    countProducts(db),
  ]);
  return [
    {
      id: "members",
      label: "Add your team",
      detail: "Add each founder and set profit shares.",
      done: members.length >= 2,
      href: "/team",
    },
    {
      id: "gst",
      label: "Set your GST details",
      detail: "Business name, GST registration and home state.",
      done: settings.businessName.trim() !== "" || settings.gstRegistered,
      href: "/settings",
    },
    {
      id: "capital",
      label: "Record the first capital in",
      detail: "Money a founder put into the business.",
      done: false,
      href: "/finance?add=capital",
    },
    {
      id: "products",
      label: "Add your products",
      detail: "Courses, plans and channels you earn from.",
      done: productCount > 0,
      href: "/settings#products",
    },
  ];
}

// -- finance ----------------------------------------------------------------------------------

export interface LedgerFilters {
  fy: FyLabel;
  /** YYYY-MM within the FY */
  month?: string | undefined;
  account?: string | undefined;
  member?: string | undefined;
  product?: string | undefined;
  source?: EntryView["source"] | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
}

export async function getLedgerPage(
  f: LedgerFilters,
): Promise<{ entries: EntryView[]; nextCursor: string | null }> {
  await requireMember("partner");
  const range = f.month ? monthRange(f.month) : fyRange(f.fy);
  return listEntries(getDb(), {
    range,
    ...(f.account ? { accountCode: f.account } : {}),
    ...(f.member ? { memberId: f.member } : {}),
    ...(f.product ? { productId: f.product } : {}),
    ...(f.source ? { source: f.source } : {}),
    ...(f.search ? { search: f.search } : {}),
    ...(f.cursor ? { cursor: f.cursor } : {}),
    limit: PAGE_SIZE,
  });
}

export async function getFinanceLookups() {
  await requireMember("partner");
  const db = getDb();
  const [accounts, members, products, settings] = await Promise.all([
    listAccounts(db),
    listMembers(db),
    listProducts(db),
    getSettings(db),
  ]);
  return {
    accounts: accounts.map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      group: a.groupName,
      perMember: a.perMember,
    })),
    members: members.map((m) => ({ id: m.id, name: m.name })),
    products: products.map((p) => ({ id: p.id, name: p.name })),
    settings,
  };
}

export async function getPnlReport(fy: FyLabel) {
  await requireMember("partner");
  return pnlReport(getDb(), fy);
}

export async function getGstReport(fy: FyLabel) {
  await requireMember("partner");
  return gstReport(getDb(), fy);
}

export async function getBudgetReport(fy: FyLabel) {
  await requireMember("partner");
  return budgetReport(getDb(), fy);
}

export async function getBudgetGrid(fy: FyLabel) {
  await requireMember("partner");
  const db = getDb();
  const months = fyMonths(fy);
  const [accounts, budgets] = await Promise.all([listAccounts(db), listBudgets(db, months)]);
  return {
    months,
    accounts: accounts
      .filter((a) => a.type === "expense")
      .map((a) => ({ code: a.code, name: a.name })),
    budgets,
  };
}

export async function getMemberBalances(asOf = todayIST()) {
  await requireMember("partner");
  const db = getDb();
  const [balances, members] = await Promise.all([balancesReport(db, asOf), listMembers(db)]);
  const names = new Map(members.map((m) => [m.id, m.name]));
  return balances.map((b) => ({ ...b, name: names.get(b.memberId) ?? "Former member" }));
}

// -- work -------------------------------------------------------------------------------------

export interface TaskBoardFilters {
  mine?: boolean;
  impact?: string | undefined;
}

export async function getTaskBoard(f: TaskBoardFilters) {
  const viewer = await requireMember("viewer");
  const db = getDb();
  const today = todayIST();
  const [rows, members, projects] = await Promise.all([
    listTasks(db, { ...(f.mine ? { assigneeId: viewer.id } : {}), limit: 200 }),
    listMembers(db),
    listProjects(db),
  ]);
  const doneCutoff = addDays(today, -14);
  const tasks = rows
    .filter((t) => (f.impact ? t.impact === f.impact : true))
    // Hide done tasks older than two weeks so the board stays readable.
    .filter((t) => t.status !== "done" || (t.completedAt ?? "") >= doneCutoff)
    .map((t) => toTaskView(t, today));
  return {
    tasks,
    members: members.map((m) => ({ id: m.id, name: m.name })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    viewerId: viewer.id,
    viewerRole: viewer.role,
  };
}

export async function getMyRecentWorkLogs() {
  const viewer = await requireMember("viewer");
  const today = todayIST();
  const logs = await listWorkLogs(getDb(), { start: addDays(today, -30), end: today }, viewer.id);
  return logs.slice(0, 15);
}

// -- team -------------------------------------------------------------------------------------

export async function getTeamMembers(includeInactive = false) {
  const viewer = await requireMember("viewer");
  const rows = await listMembers(getDb(), { includeInactive });
  const flags = { isOwner: viewer.role === "owner", isPartner: hasRole(viewer.role, "partner") };
  // Emails are only needed by the owner who edits members; profit shares are partner-and-up.
  return rows.map((m) => toTeamMemberView(m, flags));
}

export async function getContributions(range: {
  start: string;
  end: string;
}): Promise<{ rows: ContributionRow[]; financeVisible: boolean }> {
  const viewer = await requireMember("viewer");
  const db = getDb();
  // Equal weights; the score is informational only and never used for pay.
  if (!hasRole(viewer.role, "partner")) {
    // Below partner: no journal queries at all, finance fields come back null.
    const rows = await loadWorkContributions(db, range, {
      hours: 1,
      tasksDone: 1,
      contentShipped: 1,
    });
    return { rows, financeVisible: false };
  }
  const rows = await loadContributions(db, range, {
    weights: { hours: 1, tasksDone: 1, contentShipped: 1, revenueAttributed: 1 },
  });
  return { rows, financeVisible: true };
}

// -- content ----------------------------------------------------------------------------------

export async function getContentList() {
  await requireMember("viewer");
  const db = getDb();
  const today = todayIST();
  const [rows, members, products] = await Promise.all([
    listContentWithMetrics(db, last30d(today)),
    listMembers(db),
    listProducts(db),
  ]);
  return {
    rows,
    members: members.map((m) => ({ id: m.id, name: m.name })),
    products: products.map((p) => ({ id: p.id, name: p.name })),
  };
}

// -- insights ---------------------------------------------------------------------------------

export async function getInsightsPage() {
  const viewer = await requireMember("viewer");
  const db = getDb();
  const isPartner = hasRole(viewer.role, "partner");
  const [insights, ideas] = await Promise.all([
    listInsights(db, { status: "open", limit: 50, audience: isPartner ? "all" : "team" }),
    listIdeas(db, { limit: 100 }),
  ]);
  return { insights: insights.map(toInsightView), ideas };
}

// -- settings ---------------------------------------------------------------------------------

export async function getSettingsData() {
  await requireMember("partner");
  const db = getDb();
  const [settings, products] = await Promise.all([
    getSettings(db),
    listProducts(db, { includeInactive: true }),
  ]);
  return { settings, products };
}
