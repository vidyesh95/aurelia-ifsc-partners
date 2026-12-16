/**
 * Role requirements, in one place. Pure: no I/O, safe to unit test.
 * Order: viewer < member < partner < owner (see auth-core).
 */
import { AuthError, hasRole, type Role } from "./auth-core";

export const MIN_ROLE = {
  /** Dashboard, work board, team, content and insights are readable by everyone. */
  read: "viewer",
  /** Logging hours, own tasks, insight triage, ideas, content edits. */
  work: "member",
  /** Ledger, reports, imports, receipts, settings, budgets, products. */
  finance: "partner",
  settings: "partner",
  /** Generate insights now. */
  generate: "partner",
  /** Members and profit shares. */
  members: "owner",
} as const satisfies Record<string, Role>;

/** Throws a 403 AuthError when `actual` is below `required`. */
export function assertRole(actual: Role, required: Role): void {
  if (!hasRole(actual, required)) throw new AuthError(403, `Requires role ${required}`);
}

export interface TaskOwnership {
  assigneeId: string | null;
  createdBy: string | null;
}

/** Partners and owners edit any task; members only tasks assigned to or created by them. */
export function canEditTask(viewer: { id: string; role: Role }, task: TaskOwnership): boolean {
  if (hasRole(viewer.role, "partner")) return true;
  if (!hasRole(viewer.role, "member")) return false;
  return task.assigneeId === viewer.id || task.createdBy === viewer.id;
}

/** Members may only assign tasks to themselves (or leave them unassigned). */
export function canAssignTo(
  viewer: { id: string; role: Role },
  assigneeId: string | null | undefined,
): boolean {
  if (hasRole(viewer.role, "partner")) return true;
  return assigneeId === null || assigneeId === undefined || assigneeId === viewer.id;
}

export interface ContentOwnership {
  creatorId: string | null;
  editorId: string | null;
}

/** Partners and owners edit any content; members only items where they are creator or editor. */
export function canEditContent(
  viewer: { id: string; role: Role },
  item: ContentOwnership,
): boolean {
  if (hasRole(viewer.role, "partner")) return true;
  if (!hasRole(viewer.role, "member")) return false;
  return item.creatorId === viewer.id || item.editorId === viewer.id;
}

export interface ContentAssignment extends ContentOwnership {
  productId: string | null;
}

/**
 * Members may not reassign creator, editor or product on content (these drive revenue
 * attribution). Returns the names of the fields a patch would change; empty means allowed.
 */
export function reassignedContentFields(
  current: ContentAssignment,
  next: ContentAssignment,
): Array<"creatorId" | "editorId" | "productId"> {
  const changed: Array<"creatorId" | "editorId" | "productId"> = [];
  for (const k of ["creatorId", "editorId", "productId"] as const) {
    if ((current[k] ?? null) !== (next[k] ?? null)) changed.push(k);
  }
  return changed;
}
