import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "./client.ts";
import { auditLog } from "./schema.ts";
import { newId } from "./ids.ts";

export type Statement = BatchItem<"sqlite">;

/** D1 allows at most 100 bound parameters per statement; multi-row inserts must be chunked. */
export const D1_MAX_PARAMS = 100;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Rows per INSERT so that `rows * columns <= 100` bound parameters. */
export function rowsPerInsert(columns: number): number {
  return Math.max(1, Math.floor(D1_MAX_PARAMS / columns));
}

/**
 * Run statements atomically (D1 `batch` is a transaction: all or nothing). Returns the
 * per-statement results in order.
 */
export async function runBatch(db: Db, statements: readonly Statement[]): Promise<unknown[]> {
  if (statements.length === 0) return [];
  return db.batch(statements as unknown as [Statement, ...Statement[]]);
}

export interface Actor {
  actorId: string | null;
}

export interface AuditInput {
  actorId: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
}

/** An audit_log insert, to be appended to the same batch as the mutation it describes. */
export function auditStatement(db: Db, a: AuditInput): Statement {
  return db.insert(auditLog).values({
    id: newId(),
    actorMemberId: a.actorId,
    action: a.action,
    entity: a.entity,
    entityId: a.entityId ?? null,
    details: a.details ?? null,
  });
}

/**
 * Audit rows for many mutations as multi-row INSERTs (chunked under D1's bound-parameter limit),
 * so a bulk operation costs a handful of statements instead of one per row.
 */
export function auditStatements(db: Db, inputs: readonly AuditInput[]): Statement[] {
  return chunk(inputs, rowsPerInsert(7)).map((part) =>
    db.insert(auditLog).values(
      part.map((a) => ({
        id: newId(),
        actorMemberId: a.actorId,
        action: a.action,
        entity: a.entity,
        entityId: a.entityId ?? null,
        details: a.details ?? null,
      })),
    ),
  );
}
