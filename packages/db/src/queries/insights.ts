import type { InsightDraft, Kpis } from "@aurelia/core";
import { and, asc, desc, eq, inArray, max, sql, type SQL } from "drizzle-orm";
import {
  auditStatement,
  chunk,
  rowsPerInsert,
  runBatch,
  type Actor,
  type Statement,
} from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError } from "../errors.ts";
import { newId } from "../ids.ts";
import {
  ideas,
  IDEA_CATEGORIES,
  IDEA_SOURCES,
  IDEA_STATUSES,
  insights,
  INSIGHT_SEVERITIES,
  INSIGHT_STATUSES,
  kpiSnapshots,
  type Idea,
  type Insight,
  type InsightStatus,
} from "../schema.ts";
import { assertDate, clampLimit, pickDefined } from "./util.ts";

// ---------------------------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------------------------

/** Rule drafts from core `runRules`, or AI drafts of the same shape (`ruleId` optional). */
export type InsightDraftInput = Omit<InsightDraft, "ruleId"> & { ruleId?: string | null };

/**
 * Insert drafts, skipping any whose `dedupeKey` already exists (ON CONFLICT DO NOTHING).
 * Returns how many rows were actually inserted. Safe to run daily.
 */
export async function upsertInsights(
  db: Db,
  drafts: readonly InsightDraftInput[],
  source: Insight["source"],
  opts: Actor = { actorId: null },
): Promise<number> {
  const byKey = new Map<string, InsightDraftInput>();
  for (const d of drafts) {
    if (!INSIGHT_SEVERITIES.includes(d.severity)) {
      throw new DbError("invalid", `Unknown insight severity "${d.severity}"`);
    }
    if (!d.dedupeKey) throw new DbError("invalid", "dedupeKey is required");
    if (!byKey.has(d.dedupeKey)) byKey.set(d.dedupeKey, d);
  }
  if (byKey.size === 0) return 0;

  const statements: Statement[] = chunk([...byKey.values()], rowsPerInsert(12)).map((part) =>
    db
      .insert(insights)
      .values(
        part.map((d) => ({
          id: newId(),
          source,
          ruleId: d.ruleId ?? null,
          severity: d.severity,
          title: d.title,
          body: d.body,
          metrics: d.metrics ?? null,
          dedupeKey: d.dedupeKey,
        })),
      )
      .onConflictDoNothing({ target: insights.dedupeKey })
      .returning({ id: insights.id }),
  );
  const results = (await runBatch(db, statements)) as Array<Array<{ id: string }>>;
  const inserted = results.reduce((acc, rows) => acc + rows.length, 0);
  if (inserted > 0) {
    await runBatch(db, [
      auditStatement(db, {
        actorId: opts.actorId,
        action: "insight.create",
        entity: "insight",
        details: { source, inserted, offered: byKey.size },
      }),
    ]);
  }
  return inserted;
}

export type InsightFilter = InsightStatus | "open" | readonly InsightStatus[];

/**
 * Rule ids whose insights carry no finance figures, so non-partners may see them. Everything
 * else (every other rule, and every `source = 'ai'` insight) is partner-only: the text and
 * `metrics` of those can quote revenue, cash, costs or member balances.
 */
export const TEAM_VISIBLE_RULE_IDS: readonly string[] = ["compliance_due_soon", "low_click_video"];

/** True when a non-partner may see (and triage) this insight. */
export function isTeamVisibleInsight(i: Pick<Insight, "source" | "ruleId">): boolean {
  return i.source === "rule" && i.ruleId !== null && TEAM_VISIBLE_RULE_IDS.includes(i.ruleId);
}

export type InsightAudience = "all" | "team";

export interface ListInsightsQuery {
  /** `open` = new or acked (not yet actioned or dismissed). Omit for all. */
  status?: InsightFilter;
  limit?: number;
  /**
   * `all` (default) returns everything. `team` returns only team-visible insights with
   * `metrics` dropped (null), for viewers below partner.
   */
  audience?: InsightAudience;
}

const SEVERITY_RANK = sql`case ${insights.severity} when 'critical' then 0 when 'warn' then 1 else 2 end`;

/** Most severe first, newest first within a severity. */
export async function listInsights(db: Db, q: ListInsightsQuery = {}): Promise<Insight[]> {
  const where: SQL[] = [];
  if (q.status === "open") where.push(inArray(insights.status, ["new", "acked"]));
  else if (q.status) {
    const list = Array.isArray(q.status) ? [...q.status] : [q.status as InsightStatus];
    where.push(inArray(insights.status, list));
  }
  const team = q.audience === "team";
  if (team) {
    where.push(eq(insights.source, "rule"), inArray(insights.ruleId, [...TEAM_VISIBLE_RULE_IDS]));
  }
  const rows = await db
    .select()
    .from(insights)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(SEVERITY_RANK, desc(insights.createdAt), desc(insights.id))
    .limit(clampLimit(q.limit, 50, 200));
  return team ? rows.map((r) => ({ ...r, metrics: null })) : rows;
}

export async function getInsight(db: Db, id: string): Promise<Insight | null> {
  return (await db.select().from(insights).where(eq(insights.id, id)).get()) ?? null;
}

export async function setInsightStatus(
  db: Db,
  id: string,
  status: InsightStatus,
  opts: Actor,
): Promise<void> {
  if (!INSIGHT_STATUSES.includes(status)) {
    throw new DbError("invalid", `Unknown insight status "${status}"`);
  }
  const current = await db
    .select({ id: insights.id, status: insights.status })
    .from(insights)
    .where(eq(insights.id, id))
    .get();
  if (!current) throw new DbError("not_found", `Insight ${id} does not exist`);
  await runBatch(db, [
    db.update(insights).set({ status, actedBy: opts.actorId }).where(eq(insights.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "insight.status",
      entity: "insight",
      entityId: id,
      details: { from: current.status, to: status },
    }),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Ideas
// ---------------------------------------------------------------------------------------------

export interface IdeaInput {
  title: string;
  category: Idea["category"];
  /** 1..10 each; `score` = impact x confidence x ease (computed by the database). */
  impact: number;
  confidence: number;
  ease: number;
  description?: string | null;
  source?: Idea["source"];
  proposerId?: string | null;
  expectedValuePaise?: number | null;
  status?: Idea["status"];
  taskId?: string | null;
  result?: string | null;
}

function validateIdea(input: Partial<IdeaInput>): void {
  if (input.title !== undefined && !input.title.trim()) {
    throw new DbError("invalid", "title is required");
  }
  if (input.category !== undefined && !IDEA_CATEGORIES.includes(input.category)) {
    throw new DbError("invalid", `Unknown idea category "${input.category}"`);
  }
  if (input.source !== undefined && !IDEA_SOURCES.includes(input.source)) {
    throw new DbError("invalid", `Unknown idea source "${input.source}"`);
  }
  if (input.status !== undefined && !IDEA_STATUSES.includes(input.status)) {
    throw new DbError("invalid", `Unknown idea status "${input.status}"`);
  }
  for (const k of ["impact", "confidence", "ease"] as const) {
    const v = input[k];
    if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > 10)) {
      throw new DbError("invalid", `${k} must be a whole number from 1 to 10`);
    }
  }
}

export async function createIdea(db: Db, input: IdeaInput, opts: Actor): Promise<{ id: string }> {
  validateIdea(input);
  const id = newId();
  await runBatch(db, [
    db.insert(ideas).values({
      id,
      title: input.title.trim(),
      description: input.description ?? null,
      source: input.source ?? "human",
      proposerId: input.proposerId ?? opts.actorId,
      category: input.category,
      impact: input.impact,
      confidence: input.confidence,
      ease: input.ease,
      expectedValuePaise: input.expectedValuePaise ?? null,
      status: input.status ?? "suggested",
      taskId: input.taskId ?? null,
      result: input.result ?? null,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "idea.create",
      entity: "idea",
      entityId: id,
      details: { title: input.title, category: input.category },
    }),
  ]);
  return { id };
}

export async function getIdea(db: Db, id: string): Promise<Idea | null> {
  return (await db.select().from(ideas).where(eq(ideas.id, id)).get()) ?? null;
}

export async function updateIdea(
  db: Db,
  id: string,
  patch: Partial<IdeaInput>,
  opts: Actor,
): Promise<Idea> {
  validateIdea(patch);
  const current = await getIdea(db, id);
  if (!current) throw new DbError("not_found", `Idea ${id} does not exist`);
  const set = pickDefined({ ...patch, title: patch.title?.trim() });
  if (Object.keys(set).length === 0) return current;
  await runBatch(db, [
    db.update(ideas).set(set).where(eq(ideas.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "idea.update",
      entity: "idea",
      entityId: id,
      details: { ...set },
    }),
  ]);
  return (await getIdea(db, id))!;
}

/** Highest score first (ties: newest first). */
export async function listIdeas(
  db: Db,
  q: { status?: Idea["status"]; category?: Idea["category"]; limit?: number } = {},
): Promise<Idea[]> {
  const where: SQL[] = [];
  if (q.status) where.push(eq(ideas.status, q.status));
  if (q.category) where.push(eq(ideas.category, q.category));
  return db
    .select()
    .from(ideas)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(desc(ideas.score), desc(ideas.createdAt), desc(ideas.id))
    .limit(clampLimit(q.limit, 100, 500));
}

// ---------------------------------------------------------------------------------------------
// KPI snapshots
// ---------------------------------------------------------------------------------------------

/** Scalar KPI values by id. Non-numeric entries (e.g. `costGrowthByGroupMoM`) are skipped. */
export function kpiScalars(kpis: Kpis | Record<string, unknown>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(kpis)) {
    if (v === null) out[k] = null;
    else if (typeof v === "number") out[k] = Number.isFinite(v) ? v : null;
  }
  return out;
}

/** Upsert one snapshot row per scalar KPI for `date`. Returns the number of metrics saved. */
export async function saveKpiSnapshots(
  db: Db,
  date: string,
  kpis: Kpis | Record<string, unknown>,
): Promise<number> {
  assertDate(date);
  const rows = Object.entries(kpiScalars(kpis)).map(([metric, value]) => ({ date, metric, value }));
  if (rows.length === 0) return 0;
  await runBatch(
    db,
    chunk(rows, rowsPerInsert(3)).map((part) =>
      db
        .insert(kpiSnapshots)
        .values(part)
        .onConflictDoUpdate({
          target: [kpiSnapshots.date, kpiSnapshots.metric],
          set: { value: sql`excluded.value` },
        }),
    ),
  );
  return rows.length;
}

/** The most recent snapshot day and its metric values, or `null` when nothing is saved. */
export async function latestKpiSnapshots(
  db: Db,
): Promise<{ date: string; values: Record<string, number | null> } | null> {
  const latest = await db
    .select({ date: max(kpiSnapshots.date) })
    .from(kpiSnapshots)
    .get();
  if (!latest?.date) return null;
  const rows = await db
    .select({ metric: kpiSnapshots.metric, value: kpiSnapshots.value })
    .from(kpiSnapshots)
    .where(eq(kpiSnapshots.date, latest.date))
    .orderBy(asc(kpiSnapshots.metric));
  return { date: latest.date, values: Object.fromEntries(rows.map((r) => [r.metric, r.value])) };
}

/** Daily history of one metric, oldest first (for sparklines). */
export async function kpiHistory(
  db: Db,
  metric: string,
  range: { start?: string; end?: string } = {},
): Promise<Array<{ date: string; value: number | null }>> {
  const where: SQL[] = [eq(kpiSnapshots.metric, metric)];
  if (range.start) where.push(sql`${kpiSnapshots.date} >= ${range.start}`);
  if (range.end) where.push(sql`${kpiSnapshots.date} <= ${range.end}`);
  return db
    .select({ date: kpiSnapshots.date, value: kpiSnapshots.value })
    .from(kpiSnapshots)
    .where(and(...where))
    .orderBy(asc(kpiSnapshots.date));
}
