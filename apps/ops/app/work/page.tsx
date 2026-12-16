import { ListChecks } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Sheet } from "@/components/sheet";
import { StaticTable } from "@/components/static-table";
import { buttonVariants } from "@/components/ui/button";
import { getMyRecentWorkLogs, getTaskBoard } from "@/lib/data";
import { firstParam, formatDay, formatDuration } from "@/lib/format";
import { hasRole } from "@/lib/auth-core";
import type { TaskStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LogHoursForm, StatusSelect, TaskForm } from "./forms";

export const metadata = { title: "Work" };

const COLUMNS: Array<{ status: TaskStatus; label: string }> = [
  { status: "todo", label: "To do" },
  { status: "doing", label: "In progress" },
  { status: "blocked", label: "Blocked" },
  { status: "done", label: "Done (last 14 days)" },
];
const PRIORITY: Record<number, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
const IMPACTS = ["revenue", "cost", "growth", "ops", "compliance"] as const;

export default async function WorkPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const mine = firstParam(sp.show) === "mine";
  const impactParam = firstParam(sp.impact);
  const impact = (IMPACTS as readonly string[]).includes(impactParam ?? "")
    ? impactParam
    : undefined;
  const [board, logs] = await Promise.all([getTaskBoard({ mine, impact }), getMyRecentWorkLogs()]);
  const canWrite = hasRole(board.viewerRole, "member");
  const canAssignOthers = hasRole(board.viewerRole, "partner");
  const isPartner = canAssignOthers;
  const taskTitles = new Map(board.tasks.map((t) => [t.id, t.title]));
  const openTasks = board.tasks.filter((t) => t.status !== "done");
  const q = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { show: mine ? "mine" : undefined, impact, ...extra };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/work?${s}` : "/work";
  };

  return (
    <>
      <PageHeader
        title="Work"
        description="What needs doing, who is on it, and the hours that went in."
        actions={
          canWrite ? (
            <div className="flex gap-2">
              <Sheet
                trigger="Log hours"
                title="Log hours"
                description="Time you spent, for you only."
              >
                <LogHoursForm tasks={openTasks.map((t) => ({ id: t.id, title: t.title }))} />
              </Sheet>
              <Sheet trigger="New task" triggerVariant="primary" title="New task">
                <TaskForm
                  members={board.members}
                  canAssignOthers={canAssignOthers}
                  viewerId={board.viewerId}
                />
              </Sheet>
            </div>
          ) : null
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Link
          href={q({ show: undefined })}
          aria-current={!mine ? "true" : undefined}
          className={buttonVariants({ variant: mine ? "ghost" : "secondary", size: "sm" })}
        >
          All tasks
        </Link>
        <Link
          href={q({ show: "mine" })}
          aria-current={mine ? "true" : undefined}
          className={buttonVariants({ variant: mine ? "secondary" : "ghost", size: "sm" })}
        >
          Mine
        </Link>
        <span className="mx-1 h-4 w-px bg-border" aria-hidden />
        <Link
          href={q({ impact: undefined })}
          className={buttonVariants({ variant: impact ? "ghost" : "secondary", size: "sm" })}
        >
          Any impact
        </Link>
        {IMPACTS.map((i) => (
          <Link
            key={i}
            href={q({ impact: i })}
            className={buttonVariants({
              variant: impact === i ? "secondary" : "ghost",
              size: "sm",
            })}
          >
            {i[0]!.toUpperCase() + i.slice(1)}
          </Link>
        ))}
      </div>

      {board.tasks.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="No tasks here"
          description="Create a task, or change the filters above."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((col) => {
            const items = board.tasks.filter((t) => t.status === col.status);
            return (
              <section
                key={col.status}
                aria-label={col.label}
                className="min-w-0 rounded-lg border border-border bg-surface p-3"
              >
                <h2 className="mb-2 flex items-baseline justify-between text-sm font-semibold">
                  {col.label}
                  <span className="text-xs font-normal text-muted">{items.length}</span>
                </h2>
                <ul className="space-y-2">
                  {items.map((t) => {
                    const editable =
                      isPartner ||
                      (canWrite &&
                        (t.assigneeId === board.viewerId || t.createdBy === board.viewerId));
                    return (
                      <li key={t.id} className="rounded-md border border-border bg-bg p-2.5">
                        <div className="text-sm font-medium text-fg">{t.title}</div>
                        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted">
                          <span>{t.assigneeName ?? "Unassigned"}</span>
                          <span>{PRIORITY[t.priority]}</span>
                          <span>{t.impact}</span>
                          {t.dueOn ? (
                            <span className={cn(t.overdue && "font-medium text-critical-text")}>
                              {t.overdue ? "Overdue " : "Due "}
                              {formatDay(t.dueOn)}
                            </span>
                          ) : null}
                          {t.recurrence ? <span>Repeats {t.recurrence}</span> : null}
                        </div>
                        {editable ? (
                          <div className="mt-2 flex items-center gap-2">
                            <StatusSelect taskId={t.id} status={t.status} disabled={false} />
                            <Sheet
                              trigger="Edit"
                              triggerVariant="ghost"
                              triggerSize="sm"
                              title="Edit task"
                            >
                              <TaskForm
                                task={t}
                                members={board.members}
                                canAssignOthers={canAssignOthers}
                                viewerId={board.viewerId}
                              />
                            </Sheet>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      <section className="mt-8">
        <h2 className="mb-2 text-base font-semibold">My recent hours</h2>
        {logs.length === 0 ? (
          <p className="text-sm text-muted">Nothing logged in the last 30 days.</p>
        ) : (
          <StaticTable
            caption="Your work logs from the last 30 days"
            rows={logs}
            rowKey={(l) => l.id}
            columns={[
              { header: "Date", value: (l) => formatDay(l.date), nowrap: true },
              { header: "Time", value: (l) => formatDuration(l.minutes), nowrap: true },
              {
                header: "Task",
                value: (l) => (l.taskId ? (taskTitles.get(l.taskId) ?? "Earlier task") : null),
                hideOnMobile: true,
              },
              { header: "Note", value: (l) => l.note, rowHeader: true },
            ]}
          />
        )}
      </section>
    </>
  );
}
