import {
  addDays,
  addMonths,
  makeDate,
  monthKey,
  parseDate,
  parseMonthKey,
  todayIST,
} from "@aurelia/core";
import { and, asc, desc, eq, getTableColumns, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { auditStatement, runBatch, type Actor, type Statement } from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError } from "../errors.ts";
import { newId, nowIso } from "../ids.ts";
import {
  auditLog,
  CONTRIBUTION_KINDS,
  contributions,
  members,
  projects,
  TASK_IMPACTS,
  TASK_STATUSES,
  tasks,
  workLogs,
  type Contribution,
  type Project,
  type Task,
  type TaskImpact,
  type TaskStatus,
  type WorkLog,
} from "../schema.ts";
import {
  assertDate,
  assertNonNegativeInt,
  assertPositiveInt,
  assertRange,
  clampLimit,
  dateBetween,
  pickDefined,
  type LedgerRange,
} from "./util.ts";

// ---------------------------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------------------------

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** True for `daily`, `weekly:1-7` (Mon=1) and `monthly:1-31`. */
export function isValidRecurrence(rule: string): boolean {
  return /^(daily|weekly:[1-7]|monthly:([1-9]|[12]\d|3[01]))$/.test(rule);
}

/**
 * The first occurrence of `rule` strictly after the date `after`.
 * - `daily`: the next day. `weekly:N`: the next ISO weekday N (Mon=1..Sun=7).
 * - `monthly:D`: day D of the month (clamped to the month length, so 31 means month end).
 */
export function nextOccurrence(rule: string, after: string): string {
  if (!isValidRecurrence(rule)) throw new RangeError(`Invalid recurrence "${rule}"`);
  if (rule === "daily") return addDays(after, 1);
  const [kind, arg] = rule.split(":") as [string, string];
  const n = Number(arg);
  if (kind === "weekly") {
    const { year, month, day } = parseDate(after);
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const iso = dow === 0 ? 7 : dow;
    return addDays(after, (n - iso + 7) % 7 || 7);
  }
  const at = (key: string): string => {
    const { year, month } = parseMonthKey(key);
    return makeDate(year, month, Math.min(n, daysInMonth(year, month)));
  };
  const sameMonth = at(monthKey(after));
  return sameMonth > after ? sameMonth : at(addMonths(monthKey(after), 1));
}

// ---------------------------------------------------------------------------------------------
// Projects & tasks
// ---------------------------------------------------------------------------------------------

export async function createProject(
  db: Db,
  input: { name: string; productId?: string | null },
  opts: Actor,
): Promise<{ id: string }> {
  if (!input.name.trim()) throw new DbError("invalid", "name is required");
  const id = newId();
  await runBatch(db, [
    db.insert(projects).values({ id, name: input.name.trim(), productId: input.productId ?? null }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "project.create",
      entity: "project",
      entityId: id,
      details: { name: input.name },
    }),
  ]);
  return { id };
}

export async function listProjects(
  db: Db,
  opts: { status?: Project["status"] } = {},
): Promise<Project[]> {
  const q = db.select().from(projects);
  return (opts.status ? q.where(eq(projects.status, opts.status)) : q).orderBy(asc(projects.name));
}

export interface TaskInput {
  title: string;
  projectId?: string | null;
  description?: string | null;
  assigneeId?: string | null;
  status?: TaskStatus;
  /** 1 (urgent) .. 4 (low). Default 3. */
  priority?: number;
  impact?: TaskImpact;
  dueOn?: string | null;
  estimateMinutes?: number | null;
  /** `daily`, `weekly:<1-7>` or `monthly:<1-31>`. */
  recurrence?: string | null;
}

function validateTaskFields(input: Partial<TaskInput>): void {
  if (input.title !== undefined && !input.title.trim()) {
    throw new DbError("invalid", "title is required");
  }
  if (input.status !== undefined && !TASK_STATUSES.includes(input.status)) {
    throw new DbError("invalid", `Unknown task status "${input.status}"`);
  }
  if (input.impact !== undefined && !TASK_IMPACTS.includes(input.impact)) {
    throw new DbError("invalid", `Unknown task impact "${input.impact}"`);
  }
  if (input.priority !== undefined && ![1, 2, 3, 4].includes(input.priority)) {
    throw new DbError("invalid", "priority must be 1, 2, 3 or 4");
  }
  if (input.dueOn) assertDate(input.dueOn, "dueOn");
  if (input.estimateMinutes != null) assertPositiveInt(input.estimateMinutes, "estimateMinutes");
  if (input.recurrence && !isValidRecurrence(input.recurrence)) {
    throw new DbError(
      "invalid",
      `recurrence must be "daily", "weekly:1-7" or "monthly:1-31", got "${input.recurrence}"`,
    );
  }
}

export async function createTask(db: Db, input: TaskInput, opts: Actor): Promise<{ id: string }> {
  validateTaskFields(input);
  const id = newId();
  const status = input.status ?? "todo";
  await runBatch(db, [
    db.insert(tasks).values({
      id,
      projectId: input.projectId ?? null,
      title: input.title.trim(),
      description: input.description ?? null,
      assigneeId: input.assigneeId ?? null,
      status,
      priority: input.priority ?? 3,
      impact: input.impact ?? "ops",
      dueOn: input.dueOn ?? null,
      estimateMinutes: input.estimateMinutes ?? null,
      recurrence: input.recurrence ?? null,
      completedAt: status === "done" ? nowIso() : null,
      createdBy: opts.actorId,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "task.create",
      entity: "task",
      entityId: id,
      details: { title: input.title, assigneeId: input.assigneeId ?? null },
    }),
  ]);
  return { id };
}

export async function getTask(db: Db, id: string): Promise<Task | null> {
  return (await db.select().from(tasks).where(eq(tasks.id, id)).get()) ?? null;
}

/** Edit task fields other than status (use `updateTaskStatus` for that). */
export async function updateTask(
  db: Db,
  id: string,
  patch: Omit<Partial<TaskInput>, "status">,
  opts: Actor,
): Promise<Task> {
  validateTaskFields(patch);
  const current = await getTask(db, id);
  if (!current) throw new DbError("not_found", `Task ${id} does not exist`);
  const set = pickDefined({
    title: patch.title?.trim(),
    projectId: patch.projectId,
    description: patch.description,
    assigneeId: patch.assigneeId,
    priority: patch.priority,
    impact: patch.impact,
    dueOn: patch.dueOn,
    estimateMinutes: patch.estimateMinutes,
    recurrence: patch.recurrence,
  });
  if (Object.keys(set).length === 0) return current;
  await runBatch(db, [
    db.update(tasks).set(set).where(eq(tasks.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "task.update",
      entity: "task",
      entityId: id,
      details: { ...set },
    }),
  ]);
  return (await getTask(db, id))!;
}

export async function deleteTask(db: Db, id: string, opts: Actor): Promise<void> {
  const current = await getTask(db, id);
  if (!current) throw new DbError("not_found", `Task ${id} does not exist`);
  await runBatch(db, [
    db.delete(tasks).where(eq(tasks.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "task.delete",
      entity: "task",
      entityId: id,
      details: { title: current.title },
    }),
  ]);
}

const NOW_EXPR = sql`strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

/**
 * `INSERT INTO table SELECT <values> WHERE changes() > 0 [AND extraWhere]`: a row that is written
 * only if the previous statement of the same batch changed something (`changes()` is that of the
 * last completed INSERT/UPDATE/DELETE on the connection, and a statement that inserts nothing
 * resets it to 0, so guarded statements chain). `values` is keyed by Drizzle property name;
 * unspecified columns are NULL, timestamps are "now".
 */
function insertWhenPreviousChanged(
  db: Db,
  table: SQLiteTable,
  values: Record<string, unknown>,
  extraWhere?: SQL,
) {
  const select = sql.join(
    Object.entries(getTableColumns(table)).map(([key, col]) => {
      if (key in values) return sql`${values[key] ?? null}`;
      return /^(created_at|updated_at|at)$/.test(col.name) ? NOW_EXPR : sql`null`;
    }),
    sql`, `,
  );
  return db
    .insert(table)
    .select(
      () =>
        sql`select ${select} where changes() > 0${extraWhere ? sql` and ${extraWhere}` : sql``}`,
    );
}

export interface TaskStatusOptions extends Actor {
  /** Today's IST date; defaults to the clock. Injectable for tests. */
  today?: string;
}

/**
 * Change a task's status. Moving to `done` stamps `completed_at`; moving away clears it.
 *
 * Completing a task with a `recurrence` spawns the next occurrence, atomically and exactly once:
 * - the completion is `UPDATE ... WHERE status <> 'done'`, and the audit row and the successor
 *   are `INSERT ... SELECT ... WHERE changes() > 0`, so a concurrent (or repeated) completion
 *   that finds the task already done changes nothing and spawns nothing;
 * - `tasks.recurs_from_task_id` is UNIQUE and the successor INSERT is `ON CONFLICT DO NOTHING`,
 *   so reopening and re-completing never creates a second successor either.
 *
 * The next due date is the first occurrence after `max(dueOn, today)`: an overdue daily task
 * spawns tomorrow, never a date in the past. `next` is only returned to the call that actually
 * completed the task.
 */
export async function updateTaskStatus(
  db: Db,
  taskId: string,
  status: TaskStatus,
  opts: TaskStatusOptions,
): Promise<{ task: Task; next: Task | null }> {
  if (!TASK_STATUSES.includes(status))
    throw new DbError("invalid", `Unknown task status "${status}"`);
  const task = await getTask(db, taskId);
  if (!task) throw new DbError("not_found", `Task ${taskId} does not exist`);
  if (task.status === status) return { task, next: null };

  if (status !== "done") {
    await runBatch(db, [
      db.update(tasks).set({ status, completedAt: null }).where(eq(tasks.id, taskId)),
      auditStatement(db, {
        actorId: opts.actorId,
        action: "task.status",
        entity: "task",
        entityId: taskId,
        details: { from: task.status, to: status, nextTaskId: null },
      }),
    ]);
    return { task: (await getTask(db, taskId))!, next: null };
  }

  const statements: Statement[] = [
    db
      .update(tasks)
      .set({ status, completedAt: nowIso() })
      .where(and(eq(tasks.id, taskId), ne(tasks.status, "done"))),
    // Only if the update above changed a row.
    insertWhenPreviousChanged(db, auditLog, {
      id: newId(),
      actorMemberId: opts.actorId,
      action: "task.status",
      entity: "task",
      entityId: taskId,
      details: JSON.stringify({ from: task.status, to: status }),
    }),
  ];
  const successorId = newId();
  if (task.recurrence && isValidRecurrence(task.recurrence)) {
    const today = opts.today ?? todayIST();
    const base = task.dueOn && task.dueOn > today ? task.dueOn : today;
    const dueOn = nextOccurrence(task.recurrence, base);
    const alreadyThere = sql`not exists (
      select 1 from tasks
      where title = ${task.title} and due_on = ${dueOn} and recurrence = ${task.recurrence}
        and project_id is ${task.projectId} and id <> ${taskId})`;
    statements.push(
      insertWhenPreviousChanged(
        db,
        tasks,
        {
          id: successorId,
          projectId: task.projectId,
          title: task.title,
          description: task.description,
          assigneeId: task.assigneeId,
          status: "todo",
          priority: task.priority,
          impact: task.impact,
          dueOn,
          estimateMinutes: task.estimateMinutes,
          recurrence: task.recurrence,
          recurringFromTaskId: taskId,
          createdBy: opts.actorId,
        },
        alreadyThere,
      ).onConflictDoNothing({ target: tasks.recurringFromTaskId }),
    );
  }
  const results = (await runBatch(db, statements)) as Array<{ meta?: { changes?: number } }>;
  const completedHere = (results[0]?.meta?.changes ?? 0) > 0;
  const updated = (await getTask(db, taskId))!;
  if (!completedHere) return { task: updated, next: null };
  // The successor row only exists under our id if our INSERT actually wrote it (it is skipped
  // when one already exists for this task or an equivalent task was created by hand).
  return { task: updated, next: await getTask(db, successorId) };
}

export interface TaskFilters {
  assigneeId?: string;
  projectId?: string;
  status?: TaskStatus | readonly TaskStatus[];
  /** Everything except `done`. */
  open?: boolean;
  /** Due on or before this date (overdue included); tasks without a due date are excluded. */
  dueOnOrBefore?: string;
  limit?: number;
}

export type TaskListItem = Task & { assigneeName: string | null; projectName: string | null };

/** Ordered by due date (soonest first, undated last), then priority, then newest. */
export async function listTasks(db: Db, f: TaskFilters = {}): Promise<TaskListItem[]> {
  const where: SQL[] = [];
  if (f.assigneeId) where.push(eq(tasks.assigneeId, f.assigneeId));
  if (f.projectId) where.push(eq(tasks.projectId, f.projectId));
  if (f.status) {
    const list = Array.isArray(f.status) ? [...f.status] : [f.status as TaskStatus];
    where.push(inArray(tasks.status, list));
  }
  if (f.open) where.push(ne(tasks.status, "done"));
  if (f.dueOnOrBefore) {
    assertDate(f.dueOnOrBefore, "dueOnOrBefore");
    where.push(lte(tasks.dueOn, f.dueOnOrBefore));
  }
  const rows = await db
    .select({
      task: tasks,
      assigneeName: members.name,
      projectName: projects.name,
    })
    .from(tasks)
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .leftJoin(projects, eq(projects.id, tasks.projectId))
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(
      sql`${tasks.dueOn} is null`,
      asc(tasks.dueOn),
      asc(tasks.priority),
      desc(tasks.createdAt),
      desc(tasks.id),
    )
    .limit(clampLimit(f.limit, 200, 500));
  return rows.map((r) => ({ ...r.task, assigneeName: r.assigneeName, projectName: r.projectName }));
}

// ---------------------------------------------------------------------------------------------
// Work logs & contributions
// ---------------------------------------------------------------------------------------------

export interface WorkLogInput {
  memberId: string;
  date: string;
  minutes: number;
  taskId?: string | null;
  note?: string | null;
  deliverableUrl?: string | null;
}

export async function logWork(db: Db, input: WorkLogInput, opts: Actor): Promise<{ id: string }> {
  assertDate(input.date);
  assertPositiveInt(input.minutes, "minutes");
  const id = newId();
  await runBatch(db, [
    db.insert(workLogs).values({
      id,
      memberId: input.memberId,
      taskId: input.taskId ?? null,
      date: input.date,
      minutes: input.minutes,
      note: input.note ?? null,
      deliverableUrl: input.deliverableUrl ?? null,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "work.log",
      entity: "work_log",
      entityId: id,
      details: { memberId: input.memberId, date: input.date, minutes: input.minutes },
    }),
  ]);
  return { id };
}

export async function listWorkLogs(
  db: Db,
  range: LedgerRange,
  memberId?: string,
): Promise<WorkLog[]> {
  assertRange(range);
  const where: SQL[] = [];
  const dateCond = dateBetween(workLogs.date, range);
  if (dateCond) where.push(dateCond);
  if (memberId) where.push(eq(workLogs.memberId, memberId));
  return db
    .select()
    .from(workLogs)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(workLogs.date), desc(workLogs.id));
}

export interface ContributionInput {
  memberId: string;
  kind: Contribution["kind"];
  date: string;
  valuePaise?: number | null;
  minutes?: number | null;
  note?: string | null;
  journalEntryId?: string | null;
}

export async function recordContribution(
  db: Db,
  input: ContributionInput,
  opts: Actor,
): Promise<{ id: string }> {
  if (!CONTRIBUTION_KINDS.includes(input.kind)) {
    throw new DbError("invalid", `Unknown contribution kind "${input.kind}"`);
  }
  assertDate(input.date);
  if (input.valuePaise != null) assertNonNegativeInt(input.valuePaise, "valuePaise");
  if (input.minutes != null) assertPositiveInt(input.minutes, "minutes");
  const id = newId();
  await runBatch(db, [
    db.insert(contributions).values({
      id,
      memberId: input.memberId,
      kind: input.kind,
      date: input.date,
      valuePaise: input.valuePaise ?? null,
      minutes: input.minutes ?? null,
      note: input.note ?? null,
      journalEntryId: input.journalEntryId ?? null,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "contribution.record",
      entity: "contribution",
      entityId: id,
      details: { memberId: input.memberId, kind: input.kind, valuePaise: input.valuePaise ?? null },
    }),
  ]);
  return { id };
}

export async function listContributions(
  db: Db,
  range: LedgerRange,
  memberId?: string,
): Promise<Contribution[]> {
  assertRange(range);
  const where: SQL[] = [];
  const dateCond = dateBetween(contributions.date, range);
  if (dateCond) where.push(dateCond);
  if (memberId) where.push(eq(contributions.memberId, memberId));
  return db
    .select()
    .from(contributions)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(contributions.date), desc(contributions.id));
}
