/** Work writes (tasks, hour logs) shared by server actions and the JSON API. */
import { todayIST } from "@aurelia/core";
import { createTask, getTask, logWork, updateTask, updateTaskStatus } from "@aurelia/db";
import { ServiceError, fieldError } from "../errors";
import { assertRole, canAssignTo, canEditTask, MIN_ROLE } from "../permissions";
import {
  taskSchema,
  taskStatusSchema,
  workLogApiSchema,
  workLogFormSchema,
  type WorkLogInput,
} from "../schemas";
import { actorIdOf, requireRealMemberId, type ServiceCtx } from "./ctx";

/** Log hours for the authenticated viewer (never for someone else). */
export async function recordWorkLog(ctx: ServiceCtx, input: WorkLogInput): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const memberId = requireRealMemberId(ctx.viewer);
  const date = input.date ?? todayIST();
  if (date > todayIST()) throw fieldError("date", "You cannot log time in the future");
  return logWork(
    ctx.db,
    {
      memberId,
      date,
      minutes: input.minutes,
      taskId: input.taskId ?? null,
      note: input.note,
      deliverableUrl: input.deliverableUrl ?? null,
    },
    { actorId: actorIdOf(ctx.viewer) },
  );
}

/** From the HTML form (duration text such as "1:30"). */
export async function recordWorkLogForm(ctx: ServiceCtx, raw: unknown): Promise<{ id: string }> {
  const f = workLogFormSchema.parse(raw);
  return recordWorkLog(ctx, {
    ...(f.date ? { date: f.date } : {}),
    minutes: f.duration,
    ...(f.taskId ? { taskId: f.taskId } : {}),
    note: f.note,
    ...(f.deliverableUrl ? { deliverableUrl: f.deliverableUrl } : {}),
  });
}

/** From the JSON API (`minutes` is a number). */
export async function recordWorkLogApi(ctx: ServiceCtx, raw: unknown): Promise<{ id: string }> {
  const f = workLogApiSchema.parse(raw);
  return recordWorkLog(ctx, f);
}

async function requireEditable(ctx: ServiceCtx, taskId: string) {
  const task = await getTask(ctx.db, taskId);
  if (!task) throw new ServiceError(404, "That task no longer exists");
  if (!canEditTask(ctx.viewer, task)) {
    throw new ServiceError(403, "You can only change tasks assigned to or created by you");
  }
  return task;
}

export async function saveTask(
  ctx: ServiceCtx,
  raw: unknown,
  taskId?: string,
): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const input = taskSchema.parse(raw);
  const assigneeId = input.assigneeId ?? null;
  if (!canAssignTo(ctx.viewer, assigneeId)) {
    throw fieldError("assigneeId", "You can only assign tasks to yourself");
  }
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const fields = {
    title: input.title,
    description: input.description ?? null,
    assigneeId,
    priority: input.priority,
    impact: input.impact,
    dueOn: input.dueOn ?? null,
    estimateMinutes: input.estimate ?? null,
    recurrence: input.recurrence ?? null,
  };
  if (taskId) {
    await requireEditable(ctx, taskId);
    await updateTask(ctx.db, taskId, fields, actor);
    if (input.status) await updateTaskStatus(ctx.db, taskId, input.status, actor);
    return { id: taskId };
  }
  const created = await createTask(
    ctx.db,
    { ...fields, ...(input.status ? { status: input.status } : {}) },
    actor,
  );
  return created;
}

export async function changeTaskStatus(ctx: ServiceCtx, raw: unknown) {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const { taskId, status } = taskStatusSchema.parse(raw);
  await requireEditable(ctx, taskId);
  return updateTaskStatus(ctx.db, taskId, status, { actorId: actorIdOf(ctx.viewer) });
}
