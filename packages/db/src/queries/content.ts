import { and, asc, desc, eq, getTableColumns, sql, type SQL } from "drizzle-orm";
import {
  auditStatement,
  auditStatements,
  chunk,
  rowsPerInsert,
  runBatch,
  type Actor,
  type Statement,
} from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError, isUniqueViolation } from "../errors.ts";
import { newId } from "../ids.ts";
import {
  CONTENT_KINDS,
  CONTENT_PLATFORMS,
  CONTENT_STATUSES,
  content,
  contentMetricsDaily,
  type ContentRow,
} from "../schema.ts";
import {
  assertDate,
  assertNonNegativeInt,
  assertRange,
  clampLimit,
  pickDefined,
  type LedgerRange,
} from "./util.ts";

export interface ContentInput {
  kind: ContentRow["kind"];
  platform: ContentRow["platform"];
  title: string;
  status?: ContentRow["status"];
  productId?: string | null;
  youtubeId?: string | null;
  url?: string | null;
  creatorId?: string | null;
  editorId?: string | null;
  /** Publication date, `YYYY-MM-DD`. */
  publishedAt?: string | null;
}

function validate(input: Partial<ContentInput>): void {
  if (input.kind !== undefined && !CONTENT_KINDS.includes(input.kind)) {
    throw new DbError("invalid", `Unknown content kind "${input.kind}"`);
  }
  if (input.platform !== undefined && !CONTENT_PLATFORMS.includes(input.platform)) {
    throw new DbError("invalid", `Unknown content platform "${input.platform}"`);
  }
  if (input.status !== undefined && !CONTENT_STATUSES.includes(input.status)) {
    throw new DbError("invalid", `Unknown content status "${input.status}"`);
  }
  if (input.title !== undefined && !input.title.trim()) {
    throw new DbError("invalid", "title is required");
  }
  if (input.publishedAt) assertDate(input.publishedAt, "publishedAt");
}

function contentValues(input: ContentInput, id: string) {
  return {
    id,
    kind: input.kind,
    platform: input.platform,
    title: input.title.trim(),
    status: input.status ?? (input.publishedAt ? "published" : "idea"),
    productId: input.productId ?? null,
    youtubeId: input.youtubeId ?? null,
    url: input.url ?? null,
    creatorId: input.creatorId ?? null,
    editorId: input.editorId ?? null,
    publishedAt: input.publishedAt ?? null,
  } satisfies typeof content.$inferInsert;
}

export async function createContent(
  db: Db,
  input: ContentInput,
  opts: Actor,
): Promise<{ id: string }> {
  validate(input);
  const id = newId();
  try {
    await runBatch(db, [
      db.insert(content).values(contentValues(input, id)),
      auditStatement(db, {
        actorId: opts.actorId,
        action: "content.create",
        entity: "content",
        entityId: id,
        details: { title: input.title, kind: input.kind, platform: input.platform },
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new DbError("conflict", "That YouTube video already exists");
    throw err;
  }
  return { id };
}

/**
 * Create many content items atomically (all or nothing). Every row is validated first; the
 * INSERTs are multi-row and chunked under D1's bound-parameter limit, and one audit row per item
 * goes into the same batch. Returns the new ids in input order.
 */
export async function createContentBulk(
  db: Db,
  rows: ReadonlyArray<ContentInput>,
  opts: Actor,
): Promise<{ ids: string[] }> {
  if (rows.length === 0) return { ids: [] };
  rows.forEach((r, i) => {
    try {
      validate(r);
      // `validate` only checks fields that are present; a bulk row must be complete.
      if (r.title === undefined || !r.kind || !r.platform) {
        throw new DbError("invalid", "kind, platform and title are required");
      }
    } catch (err) {
      if (err instanceof DbError) throw new DbError("invalid", `Row ${i + 1}: ${err.message}`);
      throw err;
    }
  });
  const ids = rows.map(() => newId());
  const values = rows.map((r, i) => contentValues(r, ids[i]!));
  const statements: Statement[] = chunk(
    values,
    rowsPerInsert(Object.keys(getTableColumns(content)).length),
  ).map((part) => db.insert(content).values(part));
  statements.push(
    ...auditStatements(
      db,
      rows.map((r, i) => ({
        actorId: opts.actorId,
        action: "content.create",
        entity: "content",
        entityId: ids[i]!,
        details: { title: r.title, kind: r.kind, platform: r.platform },
      })),
    ),
  );
  try {
    await runBatch(db, statements);
  } catch (err) {
    if (isUniqueViolation(err)) throw new DbError("conflict", "That YouTube video already exists");
    throw err;
  }
  return { ids };
}

export async function getContent(db: Db, id: string): Promise<ContentRow | null> {
  return (await db.select().from(content).where(eq(content.id, id)).get()) ?? null;
}

export async function updateContent(
  db: Db,
  id: string,
  patch: Partial<ContentInput>,
  opts: Actor,
): Promise<ContentRow> {
  validate(patch);
  const current = await getContent(db, id);
  if (!current) throw new DbError("not_found", `Content ${id} does not exist`);
  const set = pickDefined({ ...patch, title: patch.title?.trim() });
  if (Object.keys(set).length === 0) return current;
  try {
    await runBatch(db, [
      db.update(content).set(set).where(eq(content.id, id)),
      auditStatement(db, {
        actorId: opts.actorId,
        action: "content.update",
        entity: "content",
        entityId: id,
        details: { ...set },
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new DbError("conflict", "That YouTube video already exists");
    throw err;
  }
  return (await getContent(db, id))!;
}

/** Deletes the item and (by cascade) its daily metrics. */
export async function deleteContent(db: Db, id: string, opts: Actor): Promise<void> {
  const current = await getContent(db, id);
  if (!current) throw new DbError("not_found", `Content ${id} does not exist`);
  await runBatch(db, [
    db.delete(content).where(eq(content.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "content.delete",
      entity: "content",
      entityId: id,
      details: { title: current.title },
    }),
  ]);
}

export interface ContentFilters {
  kind?: ContentRow["kind"];
  status?: ContentRow["status"];
  creatorId?: string;
  limit?: number;
}

export async function listContent(db: Db, f: ContentFilters = {}): Promise<ContentRow[]> {
  const where: SQL[] = [];
  if (f.kind) where.push(eq(content.kind, f.kind));
  if (f.status) where.push(eq(content.status, f.status));
  if (f.creatorId) where.push(eq(content.creatorId, f.creatorId));
  return db
    .select()
    .from(content)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(sql`${content.publishedAt} is null`, desc(content.publishedAt), desc(content.id))
    .limit(clampLimit(f.limit, 200, 500));
}

export interface ContentMetricsInput {
  contentId: string;
  date: string;
  views?: number;
  watchMinutes?: number;
  subsGained?: number;
  siteClicks?: number;
}

/**
 * Bulk upsert of daily metrics. Rows sharing (contentId, date) are collapsed (last one wins)
 * and existing days are overwritten, except `siteClicks`: a row that omits it leaves the stored
 * `site_clicks` untouched (YouTube/Studio imports know nothing about site clicks). Chunked to
 * stay under D1's 100-parameter limit; all chunks run in a single atomic batch. Returns the
 * number of distinct rows written.
 */
export async function upsertContentMetrics(
  db: Db,
  rows: readonly ContentMetricsInput[],
  opts: Actor,
): Promise<number> {
  type Full = Omit<Required<ContentMetricsInput>, "siteClicks"> & { siteClicks?: number };
  const unique = new Map<string, Full>();
  for (const r of rows) {
    assertDate(r.date, "date");
    const full: Full = {
      contentId: r.contentId,
      date: r.date,
      views: r.views ?? 0,
      watchMinutes: r.watchMinutes ?? 0,
      subsGained: r.subsGained ?? 0,
      ...(r.siteClicks === undefined ? {} : { siteClicks: r.siteClicks }),
    };
    for (const k of ["views", "watchMinutes", "subsGained", "siteClicks"] as const) {
      const v = full[k];
      if (v !== undefined) assertNonNegativeInt(v, k);
    }
    unique.set(`${r.contentId}|${r.date}`, full);
  }
  if (unique.size === 0) return 0;
  const target = [contentMetricsDaily.contentId, contentMetricsDaily.date];
  const keepClicks = {
    views: sql`excluded.views`,
    watchMinutes: sql`excluded.watch_minutes`,
    subsGained: sql`excluded.subs_gained`,
  };
  const all = [...unique.values()];
  const withClicks = all.filter((r) => r.siteClicks !== undefined);
  const withoutClicks = all.filter((r) => r.siteClicks === undefined);
  const statements: Statement[] = [
    ...chunk(withClicks, rowsPerInsert(6)).map((part) =>
      db
        .insert(contentMetricsDaily)
        .values(part)
        .onConflictDoUpdate({
          target,
          set: { ...keepClicks, siteClicks: sql`excluded.site_clicks` },
        }),
    ),
    // The INSERT default (0) only applies to brand-new days; existing days keep their clicks.
    ...chunk(withoutClicks, rowsPerInsert(6)).map((part) =>
      db.insert(contentMetricsDaily).values(part).onConflictDoUpdate({ target, set: keepClicks }),
    ),
  ];
  statements.push(
    auditStatement(db, {
      actorId: opts.actorId,
      action: "content.metrics_upsert",
      entity: "content_metrics_daily",
      details: { rows: unique.size },
    }),
  );
  await runBatch(db, statements);
  return unique.size;
}

export interface ContentWithMetrics extends ContentRow {
  views: number;
  watchMinutes: number;
  subsGained: number;
  siteClicks: number;
}

/** Every content item with its metrics summed over `range` (zeros when none). */
export async function listContentWithMetrics(
  db: Db,
  range: LedgerRange,
): Promise<ContentWithMetrics[]> {
  assertRange(range);
  const m = contentMetricsDaily;
  const inRange: SQL[] = [eq(m.contentId, content.id)];
  if (range.start) inRange.push(sql`${m.date} >= ${range.start}`);
  if (range.end) inRange.push(sql`${m.date} <= ${range.end}`);
  const rows = await db
    .select({
      content,
      views: sql<number>`coalesce(sum(${m.views}), 0)`,
      watchMinutes: sql<number>`coalesce(sum(${m.watchMinutes}), 0)`,
      subsGained: sql<number>`coalesce(sum(${m.subsGained}), 0)`,
      siteClicks: sql<number>`coalesce(sum(${m.siteClicks}), 0)`,
    })
    .from(content)
    .leftJoin(m, and(...inRange))
    .groupBy(content.id)
    .orderBy(sql`${content.publishedAt} is null`, desc(content.publishedAt), asc(content.id));
  return rows.map((r) => ({
    ...r.content,
    views: Number(r.views),
    watchMinutes: Number(r.watchMinutes),
    subsGained: Number(r.subsGained),
    siteClicks: Number(r.siteClicks),
  }));
}
