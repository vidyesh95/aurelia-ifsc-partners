/**
 * Weekly R2 backup (NDJSON per table), resumable so each invocation stays tiny.
 *
 * Workers FREE plan limits drive the design: 10 ms CPU per cron invocation and a small number
 * of subrequests (D1/R2 calls). Serialising a big table in one go would blow both, and a table
 * is never held as one string. Instead the job is a small state machine:
 *
 *   dump  -> read each table in rowid pages, write every page to R2 as its own NDJSON object
 *   manifest -> write manifest.json (its presence means the backup is complete)
 *   prune -> delete backup folders older than 84 days
 *   done
 *
 * Every invocation ("tick") does at most `maxRows` rows / `maxOps` D1+R2 calls, saves its cursor
 * in `settings.backup_state` and returns. The cron fires every minute during the backup window
 * (Sunday 21:00-23:59 UTC = Monday 02:30-05:29 IST, see cloudflare.config.ts) and later ticks
 * simply continue; once done they are a single cheap read.
 *
 * CAPACITY: 180 ticks x 500 rows = 90,000 rows per week (`BACKUP_CAPACITY_ROWS`). A database
 * bigger than that cannot finish inside one window on the free plan; the daily job then raises a
 * "Last weekly backup did not finish" warning (`backupHealthDraft`) and the answer is to widen
 * the window or move to Workers Paid and raise the budget (docs/playbooks/restore.md). Objects are named deterministically (`<table>.ndjson`, then `<table>.part-0002.ndjson`
 * ...), so re-running a tick that crashed before saving its cursor overwrites the same objects.
 *
 * Not a point-in-time snapshot: writes between ticks can land in later tables/pages. For a
 * consistent restore use D1 Time Travel first (docs/playbooks/restore.md).
 */
import { addDays, daysBetween, todayIST, type InsightDraft } from "@aurelia/core";

export interface BackupStatement {
  bind(...values: unknown[]): BackupStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
/** The slice of `D1Database` the backup needs (the node:sqlite test shim satisfies it too). */
export interface BackupDb {
  prepare(sql: string): BackupStatement;
}
/** The slice of `R2Bucket` the backup needs. */
export interface BackupBucket {
  put(key: string, value: Uint8Array | string, options?: Record<string, unknown>): Promise<unknown>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
  delete(keys: string | string[]): Promise<void>;
}

/**
 * The backups bucket, or null when R2 is not bound (`R2_ENABLED` is false in
 * cloudflare.config.ts). Generated binding types drop `BACKUPS` when it is absent, so it is read
 * through this helper instead of `env.BACKUPS`.
 */
export function backupsBucket(env: object): BackupBucket | null {
  return (env as { BACKUPS?: BackupBucket }).BACKUPS ?? null;
}

export const BACKUP_PREFIX = "backups/";
export const BACKUP_RETENTION_DAYS = 84;
export const BACKUP_STATE_KEY = "backup_state";

/** Defaults sized for the free plan's 10 ms CPU. Raise on a paid plan. */
export const DEFAULT_BACKUP_BUDGET = { maxRows: 500, maxOps: 40, pageSize: 500 } as const;

/** Cron ticks in the weekly window: every minute for 3 hours (`CRON_WEEKLY_BACKUP`). */
export const BACKUP_WINDOW_TICKS = 180;
/** Most rows one weekly backup can cover with the default budget. */
export const BACKUP_CAPACITY_ROWS = BACKUP_WINDOW_TICKS * DEFAULT_BACKUP_BUDGET.maxRows;

export interface BackupBudget {
  /** Max rows serialised per invocation. */
  maxRows: number;
  /** Max D1 + R2 calls per invocation (free plan allows ~50 subrequests). */
  maxOps: number;
  /** Rows per page (also per R2 object). The brief asks for up to 1000. */
  pageSize: number;
}

type Stage = "dump" | "manifest" | "prune" | "done";

interface TableState {
  name: string;
  /** Filled lazily the first time the table is dumped. */
  columns?: string[];
  dependsOn?: string[];
  rows: number;
  bytes: number;
  files: string[];
  lastRowid: number;
  done: boolean;
}

interface BackupState {
  v: 1;
  date: string;
  startedAt: string;
  stage: Stage;
  tables: TableState[];
  migrations?: Array<{ id: number | string; name: string }>;
  pruned?: number;
}

export interface BackupResult {
  date: string;
  /** `in_progress`: call again (the cron will). `done`: manifest written and pruning finished. */
  status: "in_progress" | "done";
  /** True when this tick found the backup already complete and did nothing. */
  alreadyDone: boolean;
  tablesDone: number;
  tablesTotal: number;
  rows: number;
  bytes: number;
  pruned: number;
}

const encoder = new TextEncoder();
const quote = (ident: string): string => `"${ident.replaceAll('"', '""')}"`;

/** Rows to leave out of a dump. The cursor row would resurrect a stale backup on restore. */
const TABLE_FILTERS: Record<string, string> = {
  settings: `"key" <> '${BACKUP_STATE_KEY}'`,
};

async function readState(d1: BackupDb): Promise<BackupState | null> {
  const { results } = await d1
    .prepare("select value from settings where key = ?")
    .bind(BACKUP_STATE_KEY)
    .all<{ value: string }>();
  const raw = results[0]?.value;
  if (!raw) return null;
  try {
    const state = JSON.parse(raw) as BackupState;
    return state.v === 1 ? state : null;
  } catch {
    return null;
  }
}

async function writeState(d1: BackupDb, state: BackupState): Promise<void> {
  await d1
    .prepare(
      `insert into settings (key, value) values (?, ?)
       on conflict(key) do update set value = excluded.value,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(BACKUP_STATE_KEY, JSON.stringify(state))
    .run();
}

async function listTableNames(d1: BackupDb): Promise<string[]> {
  const { results } = await d1
    .prepare(
      `select name from sqlite_master
       where type = 'table'
         and name not like 'sqlite\\_%' escape '\\'
         and name not like '\\_cf\\_%' escape '\\'
         and name <> 'd1_migrations'
       order by name`,
    )
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/** Non-generated columns (generated ones are recomputed by SQLite and cannot be inserted). */
async function describeTable(
  d1: BackupDb,
  table: string,
): Promise<{ columns: string[]; dependsOn: string[] }> {
  const info = await d1
    .prepare(`pragma table_xinfo(${quote(table)})`)
    .all<{ name: string; hidden: number }>();
  const fks = await d1.prepare(`pragma foreign_key_list(${quote(table)})`).all<{ table: string }>();
  return {
    columns: info.results.filter((c) => c.hidden === 0).map((c) => c.name),
    dependsOn: [...new Set(fks.results.map((f) => f.table))].filter((t) => t !== table),
  };
}

async function readMigrations(d1: BackupDb): Promise<Array<{ id: number | string; name: string }>> {
  const has = await d1
    .prepare(
      "select 1 as present from sqlite_master where type = 'table' and name = 'd1_migrations'",
    )
    .all();
  if (has.results.length === 0) return [];
  const rows = await d1
    .prepare("select id, name from d1_migrations order by id")
    .all<{ id: number | string; name: string }>();
  return rows.results.map((r) => ({ id: r.id, name: r.name }));
}

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

function fileKey(date: string, table: string, part: number): string {
  const base = `${BACKUP_PREFIX}${date}/${table}`;
  return part === 1 ? `${base}.ndjson` : `${base}.part-${pad(part, 4)}.ndjson`;
}

function summarise(state: BackupState, alreadyDone: boolean): BackupResult {
  return {
    date: state.date,
    status: state.stage === "done" ? "done" : "in_progress",
    alreadyDone,
    tablesDone: state.tables.filter((t) => t.done).length,
    tablesTotal: state.tables.length,
    rows: state.tables.reduce((a, t) => a + t.rows, 0),
    bytes: state.tables.reduce((a, t) => a + t.bytes, 0),
    pruned: state.pruned ?? 0,
  };
}

/**
 * One backup tick. Starts a new backup when none exists for today's IST date, otherwise
 * continues it. Safe to call repeatedly; never does more than `budget` of work.
 */
export async function runBackup(
  d1: BackupDb,
  bucket: BackupBucket,
  now: Date = new Date(),
  budget: Partial<BackupBudget> = {},
): Promise<BackupResult> {
  const { maxRows, maxOps, pageSize } = { ...DEFAULT_BACKUP_BUDGET, ...budget };
  const today = todayIST(now);
  let ops = 0;
  let rowsLeft = maxRows;

  let state = await readState(d1);
  ops++;
  if (state && state.date === today && state.stage === "done") return summarise(state, true);
  if (!state || state.date !== today) {
    if (state && state.stage !== "done") {
      console.warn(`backup: discarding unfinished backup from ${state.date}`);
    }
    const names = await listTableNames(d1);
    ops++;
    state = {
      v: 1,
      date: today,
      startedAt: now.toISOString(),
      stage: "dump",
      tables: names.map((name) => ({
        name,
        rows: 0,
        bytes: 0,
        files: [],
        lastRowid: 0,
        done: false,
      })),
    };
    await writeState(d1, state);
    ops++;
  }

  // dump -------------------------------------------------------------------------------------
  while (state.stage === "dump" && rowsLeft > 0 && ops + 3 <= maxOps) {
    const table = state.tables.find((t) => !t.done);
    if (!table) {
      state.stage = "manifest";
      break;
    }
    if (!table.columns) {
      if (ops + 5 > maxOps) break;
      Object.assign(table, await describeTable(d1, table.name));
      ops += 2;
    }
    const limit = Math.min(pageSize, rowsLeft);
    const filter = TABLE_FILTERS[table.name];
    const { results } = await d1
      .prepare(
        `select rowid as "__rowid", ${table.columns!.map(quote).join(", ")}
         from ${quote(table.name)}
         where rowid > ?${filter ? ` and ${filter}` : ""}
         order by rowid limit ?`,
      )
      .bind(table.lastRowid, limit)
      .all<Record<string, unknown> & { __rowid: number }>();
    ops++;
    if (results.length > 0) {
      let ndjson = "";
      for (const row of results) {
        table.lastRowid = row.__rowid;
        delete (row as Partial<typeof row>).__rowid;
        ndjson += JSON.stringify(row) + "\n";
      }
      const bytes = encoder.encode(ndjson);
      const key = fileKey(state.date, table.name, table.files.length + 1);
      await bucket.put(key, bytes, { httpMetadata: { contentType: "application/x-ndjson" } });
      ops++;
      table.files.push(key);
      table.rows += results.length;
      table.bytes += bytes.byteLength;
      rowsLeft -= results.length;
    } else if (table.files.length === 0) {
      // Empty table: still write a zero-length object so a restore sees every table.
      const key = fileKey(state.date, table.name, 1);
      await bucket.put(key, new Uint8Array(0));
      ops++;
      table.files.push(key);
    }
    if (results.length < limit) table.done = true;
    if (!state.tables.some((t) => !t.done)) state.stage = "manifest";
    await writeState(d1, state); // progress survives a crash on the next page
    ops++;
  }
  if (state.stage === "dump" && !state.tables.some((t) => !t.done)) state.stage = "manifest";

  // manifest ---------------------------------------------------------------------------------
  if (state.stage === "manifest" && ops + 4 <= maxOps) {
    const migrations = await readMigrations(d1);
    ops += 2;
    const manifest = {
      version: 1,
      date: state.date,
      startedAt: state.startedAt,
      completedAt: now.toISOString(),
      consistency: "per-table pages read over several invocations; not a point-in-time snapshot",
      migrations,
      tables: state.tables.map((t) => ({
        name: t.name,
        rows: t.rows,
        bytes: t.bytes,
        files: t.files,
        columns: t.columns ?? [],
        dependsOn: t.dependsOn ?? [],
      })),
    };
    await bucket.put(
      `${BACKUP_PREFIX}${state.date}/manifest.json`,
      JSON.stringify(manifest, null, 2),
      {
        httpMetadata: { contentType: "application/json" },
      },
    );
    ops++;
    state.migrations = migrations;
    state.stage = "prune";
    await writeState(d1, state);
    ops++;
  }

  // prune ------------------------------------------------------------------------------------
  if (state.stage === "prune" && ops + 3 <= maxOps) {
    const cutoff = addDays(state.date, -BACKUP_RETENTION_DAYS);
    const stale: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({
        prefix: BACKUP_PREFIX,
        limit: 1000,
        ...(cursor ? { cursor } : {}),
      });
      ops++;
      for (const o of page.objects) {
        const date = /^backups\/(\d{4}-\d{2}-\d{2})\//.exec(o.key)?.[1];
        if (date && date < cutoff) stale.push(o.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor && ops < maxOps - 2);
    if (cursor) {
      // Out of op budget mid-listing: delete what we have, finish pruning on a later tick.
      console.warn("backup: prune listing incomplete, continuing next tick");
    }
    for (let i = 0; i < stale.length; i += 1000) {
      await bucket.delete(stale.slice(i, i + 1000));
      ops++;
    }
    state.pruned = (state.pruned ?? 0) + stale.length;
    if (!cursor) state.stage = "done";
    await writeState(d1, state);
    ops++;
  }

  return summarise(state, false);
}

/** Convenience for tests and manual runs: tick until the backup completes. */
export async function runBackupToCompletion(
  d1: BackupDb,
  bucket: BackupBucket,
  now: Date = new Date(),
  budget: Partial<BackupBudget> = {},
  maxTicks = 1000,
): Promise<BackupResult & { ticks: number }> {
  for (let tick = 1; tick <= maxTicks; tick++) {
    const result = await runBackup(d1, bucket, now, budget);
    if (result.status === "done") return { ...result, ticks: tick };
  }
  throw new Error(`backup did not finish in ${maxTicks} ticks`);
}

/**
 * Monday (IST calendar date) of the most recent backup window that has already ended as of
 * `now`. Windows end Monday 00:00 UTC (05:30 IST), so this is the latest Monday 00:00 UTC that
 * is not in the future; a backup that ran in that window carries this date in `backup_state`.
 */
export function lastEndedBackupMonday(now: Date): string {
  const utcDate = now.toISOString().slice(0, 10);
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  return addDays(utcDate, -daysSinceMonday);
}

/**
 * The warn insight for a weekly backup that did not finish, or `null` when all is well. Takes the
 * raw `settings.backup_state` JSON so the daily job needs a single settings read.
 *
 * Healthy means the newest backup belongs to the latest window that has ended and its manifest
 * is written (stage `prune` or `done`). A missing state is not flagged: a fresh install has not
 * had its first window yet. One insight per window (dedupeKey carries the window's Monday).
 */
export function backupHealthDraft(
  rawState: string | null,
  now: Date = new Date(),
): InsightDraft | null {
  if (rawState === null) return null;
  let state: Partial<BackupState> | null = null;
  try {
    state = JSON.parse(rawState) as Partial<BackupState>;
  } catch {
    // An unreadable cursor is itself a reason to look at the backup.
  }
  const monday = lastEndedBackupMonday(now);
  const complete = state?.stage === "prune" || state?.stage === "done";
  if (state && typeof state.date === "string" && state.date >= monday && complete) return null;
  const lastDate = typeof state?.date === "string" ? state.date : null;
  return {
    ruleId: "backup_incomplete",
    severity: "warn",
    title: "Last weekly backup did not finish",
    body:
      `The weekly backup that should have completed by Monday ${monday} 05:30 IST has no manifest` +
      `${lastDate ? ` (the newest one started ${lastDate} and stopped at stage "${state?.stage ?? "unknown"}")` : ""}. ` +
      `Your data is still in D1 and Time Travel covers the last 30 days, but there is no fresh copy in R2. ` +
      `Check the aurelia-jobs cron logs for backup errors; a database over ${BACKUP_CAPACITY_ROWS.toLocaleString("en-US")} rows ` +
      `cannot finish in one weekly window on the free plan. See docs/playbooks/restore.md.`,
    metrics: {
      lastBackupAgeDays: lastDate ? daysBetween(lastDate, todayIST(now)) : null,
      capacityRows: BACKUP_CAPACITY_ROWS,
    },
    dedupeKey: `backup_incomplete:${monday}`,
  };
}
