import { Lightbulb } from "lucide-react";
import Link from "next/link";
import type { Column, Row } from "@/components/data-table";
import { DataTable } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { KpiGroup } from "@/components/kpi-group";
import { PageHeader } from "@/components/page-header";
import { SeverityBadge } from "@/components/severity-badge";
import { LazyCategoryBars, LazyTrendChart } from "@/components/lazy-charts";
import { AiBadge } from "@/components/ai-badge";
import { getDashboard } from "@/lib/data";
import { formatDate, resolveFy } from "@/lib/format";
import type { OnboardingStep, TaskStatus } from "@/lib/types";

export const metadata = { title: "Dashboard" };

const PRIORITY_LABEL: Record<number, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "To do",
  doing: "In progress",
  blocked: "Blocked",
  done: "Done",
};

const FOCUS_COLUMNS: Column[] = [
  { key: "title", header: "Task", rowHeader: true },
  { key: "owner", header: "Owner", hideOnMobile: true, nowrap: true },
  { key: "due", header: "Due", kind: "date" },
  { key: "priority", header: "Priority", hideOnMobile: true, nowrap: true },
  { key: "status", header: "Status", nowrap: true },
  { key: "hours", header: "Est. hours", kind: "number", hideOnMobile: true },
];

function OnboardingChecklist({ steps }: { steps: OnboardingStep[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <section aria-label="Get started" className="rounded-lg border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-fg">Get started</h2>
      <p className="mb-3 text-xs text-muted">
        {done} of {steps.length} done. Your figures appear here once the first entry is recorded.
      </p>
      <ol className="divide-y divide-border">
        {steps.map((step) => (
          <li key={step.id} className="flex items-center justify-between gap-3 py-2.5">
            <div>
              <div
                className={
                  step.done ? "text-sm text-muted line-through" : "text-sm font-medium text-fg"
                }
              >
                {step.label}
              </div>
              <div className="text-xs text-muted">{step.detail}</div>
            </div>
            {step.done ? (
              <span className="text-xs text-muted">Done</span>
            ) : (
              <Link
                href={step.href}
                className="text-xs font-medium text-accent-text underline-offset-2 hover:underline"
              >
                Open
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { fy: fyParam } = await searchParams;
  const fy = resolveFy(fyParam);
  const dashboard = await getDashboard(fy);

  const focusRows: Row[] = dashboard.weekFocus.map((t) => ({
    id: t.id,
    title: t.title,
    owner: t.assigneeName ?? "Unassigned",
    due: t.dueOn,
    priority: PRIORITY_LABEL[t.priority] ?? "Medium",
    status: t.overdue ? "Overdue" : STATUS_LABEL[t.status],
    hours: t.estimateMinutes === null ? null : Math.round((t.estimateMinutes / 60) * 10) / 10,
  }));

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={`FY ${dashboard.fy}, figures as of ${formatDate(dashboard.asOf)}.`}
      />

      <div className="space-y-6">
        {dashboard.onboarding ? <OnboardingChecklist steps={dashboard.onboarding} /> : null}

        {dashboard.financeVisible ? (
          <>
            <div className="space-y-4">
              <KpiGroup
                title="This month"
                ids={["revenue_mtd", "expenses_mtd", "net_mtd"]}
                kpis={dashboard.kpis}
                columns={3}
              />
              <KpiGroup
                title="Financial year to date"
                ids={["revenue_fytd", "net_fytd", "margin"]}
                kpis={dashboard.kpis}
                columns={3}
              />
              <KpiGroup
                title="Position and subscriptions"
                ids={["cash", "runway", "mrr", "active_subs"]}
                kpis={dashboard.kpis}
                columns={4}
              />
              <KpiGroup
                title="YouTube to paid"
                ids={["yt_to_paid"]}
                kpis={dashboard.kpis}
                columns={3}
              />
            </div>

            <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <LazyTrendChart data={dashboard.trend} fy={dashboard.fy} />
              <LazyCategoryBars data={dashboard.expensesByGroup} />
            </div>
          </>
        ) : (
          <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
            Financial figures are visible to partners. Your insights and tasks are below.
          </p>
        )}

        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section
            aria-label="Top insights"
            className="rounded-lg border border-border bg-surface p-4"
          >
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="text-base font-semibold text-fg">Top insights</h2>
              <Link
                href={`/insights?fy=${dashboard.fy}`}
                className="text-xs font-medium text-accent-text underline-offset-2 hover:underline"
              >
                All insights
              </Link>
            </div>
            {dashboard.topInsights.length === 0 ? (
              <EmptyState
                icon={Lightbulb}
                title="No insights yet"
                description="Insights appear here as the numbers move and need your attention."
                className="border-0 py-8"
              />
            ) : (
              <ol className="divide-y divide-border">
                {dashboard.topInsights.map((insight) => (
                  <li
                    key={insight.id}
                    className="flex flex-col items-start gap-1.5 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="flex items-center gap-2">
                      <SeverityBadge severity={insight.severity} />
                      {insight.source === "ai" ? <AiBadge /> : null}
                    </div>
                    <div className="text-sm font-medium text-fg">{insight.title}</div>
                    <p className="text-xs leading-relaxed text-muted">{insight.body}</p>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label="Focus" className="rounded-lg border border-border bg-surface p-4">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-fg">Focus</h2>
                <p className="text-xs text-muted">
                  Open tasks that are overdue or due in the next 7 days.
                </p>
              </div>
              <Link
                href={`/work?fy=${dashboard.fy}`}
                className="text-xs font-medium text-accent-text underline-offset-2 hover:underline"
              >
                All work
              </Link>
            </div>
            {focusRows.length === 0 ? (
              <EmptyState
                icon={Lightbulb}
                title="Nothing due soon"
                description="Open tasks that are overdue or due within a week will be listed here."
                className="border-0 py-8"
              />
            ) : (
              <DataTable
                columns={FOCUS_COLUMNS}
                rows={focusRows}
                caption="Open tasks overdue or due within 7 days"
                initialSort={{ key: "due", direction: "asc" }}
              />
            )}
          </section>
        </div>
      </div>
    </>
  );
}
