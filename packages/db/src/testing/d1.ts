/**
 * D1Database-compatible shim over Node's built-in `node:sqlite` (in-memory by default).
 *
 * Why: `@cloudflare/vitest-pool-workers` needs Vitest 4 and this repo pins Vitest 5. The shim
 * covers what Drizzle's D1 driver and our own code call: `prepare().bind().all/first/run/raw`,
 * `batch` (transactional, rolled back on error) and `exec`.
 *
 * D1 value semantics mirrored here: booleans bind as 0/1, `undefined` is an error, `null` is
 * NULL, JS integers bind as SQLite INTEGER, ArrayBuffers/typed arrays bind as BLOB. Errors are
 * prefixed `D1_ERROR:` like the real thing.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Like } from "../client.ts";

export interface TestD1Meta {
  duration: number;
  changes: number;
  last_row_id: number;
  changed_db: boolean;
  size_after: number;
  rows_read: number;
  rows_written: number;
  served_by: string;
}

export interface TestD1Result<T = Record<string, unknown>> {
  success: true;
  results: T[];
  meta: TestD1Meta;
}

function d1Error(message: string, cause?: unknown): Error {
  return new Error(`D1_ERROR: ${message}`, cause === undefined ? undefined : { cause });
}

function normalizeParam(value: unknown): SQLInputValue {
  if (value === undefined) {
    throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  }
  if (value === null) return null;
  if (typeof value === "boolean") return value ? 1n : 0n;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`D1_TYPE_ERROR: Type 'number' not supported for value '${String(value)}'`);
    }
    return Number.isInteger(value) ? BigInt(value) : value;
  }
  if (typeof value === "string") return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error(
    `D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`,
  );
}

const WRITE_RE = /^\s*(insert|update|delete|replace)\b/i;

interface Execution {
  rows: unknown[];
  columns: string[];
  meta: TestD1Meta;
}

/** Shared by a database and its statements; see `TestD1Database.queryCount`. */
interface QueryCounter {
  queries: number;
}

export class TestD1PreparedStatement {
  readonly #db: DatabaseSync;
  readonly #sql: string;
  readonly #params: readonly unknown[];
  readonly #counter: QueryCounter;

  constructor(
    db: DatabaseSync,
    sql: string,
    params: readonly unknown[] = [],
    counter: QueryCounter = { queries: 0 },
  ) {
    this.#db = db;
    this.#sql = sql;
    this.#params = params;
    this.#counter = counter;
  }

  bind(...values: unknown[]): TestD1PreparedStatement {
    return new TestD1PreparedStatement(this.#db, this.#sql, values, this.#counter);
  }

  /** @internal used by `batch` and the other result methods. */
  execute(arrays: boolean): Execution {
    this.#counter.queries++;
    const started = performance.now();
    try {
      const params = this.#params.map(normalizeParam);
      const stmt = this.#db.prepare(this.#sql);
      const columns = stmt.columns().map((c) => c.name);
      let rows: unknown[] = [];
      let changes = 0;
      let lastRowId = 0;
      if (columns.length > 0) {
        stmt.setReturnArrays(arrays);
        rows = stmt
          .all(...params)
          .map((r) => (arrays ? [...(r as unknown as unknown[])] : { ...r }));
        if (WRITE_RE.test(this.#sql)) {
          const info = this.#db.prepare("select changes() as c, last_insert_rowid() as r").get();
          changes = Number(info?.c ?? 0);
          lastRowId = Number(info?.r ?? 0);
        }
      } else {
        const info = stmt.run(...params);
        changes = Number(info.changes);
        lastRowId = Number(info.lastInsertRowid);
      }
      return {
        rows,
        columns,
        meta: {
          duration: performance.now() - started,
          changes,
          last_row_id: lastRowId,
          changed_db: changes > 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: changes,
          served_by: "aurelia-test-d1",
        },
      };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("D1_")) throw err;
      throw d1Error(err instanceof Error ? err.message : String(err), err);
    }
  }

  async all<T = Record<string, unknown>>(): Promise<TestD1Result<T>> {
    const { rows, meta } = this.execute(false);
    return { success: true, results: rows as T[], meta };
  }

  async run<T = Record<string, unknown>>(): Promise<TestD1Result<T>> {
    const { rows, meta } = this.execute(false);
    return { success: true, results: rows as T[], meta };
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const { rows } = this.execute(false);
    const row = rows[0] as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw d1Error(`No such column: ${column}`);
    return row[column] as T;
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const { rows, columns } = this.execute(true);
    return (options?.columnNames ? [columns, ...rows] : rows) as T[];
  }
}

export class TestD1Database {
  readonly sqlite: DatabaseSync;
  readonly #counter: QueryCounter = { queries: 0 };

  /**
   * Statements executed since creation or the last `resetQueryCount()`. Every statement inside a
   * `batch` counts separately (the conservative reading of the Workers free plan's limit of 50
   * D1 queries per invocation), `exec` does not count. Use it to pin a request's query budget.
   */
  get queryCount(): number {
    return this.#counter.queries;
  }

  resetQueryCount(): void {
    this.#counter.queries = 0;
  }

  constructor(filename = ":memory:") {
    this.sqlite = new DatabaseSync(filename);
    this.sqlite.exec("PRAGMA foreign_keys = ON");
  }

  prepare(sql: string): TestD1PreparedStatement {
    return new TestD1PreparedStatement(this.sqlite, sql, [], this.#counter);
  }

  /** All statements run in one transaction; any failure rolls everything back. */
  async batch<T = Record<string, unknown>>(
    statements: readonly TestD1PreparedStatement[],
  ): Promise<TestD1Result<T>[]> {
    const nested = this.sqlite.isTransaction;
    const savepoint = "d1_batch";
    this.sqlite.exec(nested ? `SAVEPOINT ${savepoint}` : "BEGIN");
    try {
      const out: TestD1Result<T>[] = [];
      for (const stmt of statements) {
        if (!(stmt instanceof TestD1PreparedStatement)) {
          throw d1Error("batch() expects prepared statements created by this database");
        }
        const { rows, meta } = stmt.execute(false);
        out.push({ success: true, results: rows as T[], meta });
      }
      this.sqlite.exec(nested ? `RELEASE ${savepoint}` : "COMMIT");
      return out;
    } catch (err) {
      this.sqlite.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : "ROLLBACK");
      throw err;
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    const started = performance.now();
    try {
      this.sqlite.exec(sql);
    } catch (err) {
      throw d1Error(err instanceof Error ? err.message : String(err), err);
    }
    const count = sql.split(";").filter((s) => s.trim().length > 0).length;
    return { count, duration: performance.now() - started };
  }

  withSession() {
    return {
      prepare: (sql: string) => this.prepare(sql),
      batch: <T>(statements: readonly TestD1PreparedStatement[]) => this.batch<T>(statements),
      getBookmark: () => null,
    };
  }

  async dump(): Promise<ArrayBuffer> {
    throw d1Error("dump() is not supported by the test shim");
  }

  close(): void {
    this.sqlite.close();
  }
}

export type TestD1 = D1Like & {
  sqlite: DatabaseSync;
  readonly queryCount: number;
  resetQueryCount(): void;
  close(): void;
};

/** A fresh in-memory D1 with `PRAGMA foreign_keys = ON`. Cast to `D1Database` for Drizzle. */
export function createTestD1(filename = ":memory:"): TestD1 {
  return new TestD1Database(filename) as unknown as TestD1;
}
