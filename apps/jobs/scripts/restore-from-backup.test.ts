import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { demoSeedSql } from "@aurelia/db";
import { createTestD1, applyMigrations } from "@aurelia/db/testing";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { runBackupToCompletion } from "../src/backup.ts";
import { FakeBlobStore } from "../src/test-helpers.ts";
import { buildRestoreSql, orderTables, sqlLiteral } from "./restore-from-backup.ts";

let source: TestD1;
let r2: FakeBlobStore;

beforeEach(async () => {
  ({ d1: source } = await createTestDb());
  await source.exec(demoSeedSql("2026-12-15"));
  r2 = new FakeBlobStore();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("sqlLiteral", () => {
  it("escapes quotes and handles null/boolean/number", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'");
    expect(sqlLiteral(null)).toBe("NULL");
    expect(sqlLiteral(true)).toBe("1");
    expect(sqlLiteral(12.5)).toBe("12.5");
    expect(() => sqlLiteral(Number.NaN)).toThrow();
  });
});

describe("restore round trip", () => {
  it("rebuilds an identical database from a backup (in FK order, small files)", async () => {
    await runBackupToCompletion(source, r2, new Date("2026-12-14T22:00:00Z"), {
      maxRows: 300,
      maxOps: 40,
      pageSize: 250,
    });
    const manifest = JSON.parse(r2.text("backups/2026-12-15/manifest.json"));
    const files = buildRestoreSql(manifest, (key) => r2.text(key), {
      rowsPerInsert: 40,
      insertsPerFile: 25,
      onConflict: "fail",
    });
    expect(files.length).toBeGreaterThan(5);
    for (const [, sql] of files) expect(sql.length).toBeLessThan(100_000);

    // Fresh database with migrations only (no seed).
    const target = createTestD1();
    await applyMigrations(target);
    for (const [, sql] of files) target.sqlite.exec(sql);

    for (const t of manifest.tables as Array<{ name: string; columns: string[]; rows: number }>) {
      const cols = t.columns.map((c) => `"${c}"`).join(", ");
      const q = (db: TestD1) =>
        db.sqlite
          .prepare(
            `select ${cols} from "${t.name}" ${t.name === "settings" ? `where key <> 'backup_state'` : ""} order by rowid`,
          )
          .all();
      expect(q(target), t.name).toEqual(q(source));
    }
    // Generated columns are recomputed by SQLite.
    const score = (db: TestD1) =>
      db.sqlite.prepare("select id, score from ideas order by id").all();
    expect(score(target)).toEqual(score(source));
    target.close();
  });

  it("orders parents before children", () => {
    const ordered = orderTables([
      { name: "b", rows: 0, files: [], columns: [], dependsOn: ["a"] },
      { name: "c", rows: 0, files: [], columns: [], dependsOn: ["b", "a"] },
      { name: "a", rows: 0, files: [], columns: [], dependsOn: [] },
    ]).map((t) => t.name);
    expect(ordered).toEqual(["a", "b", "c"]);
  });

  it("refuses a backup whose files do not match the manifest", () => {
    const manifest = {
      version: 1,
      date: "2026-12-15",
      tables: [{ name: "t", rows: 2, files: ["f"], columns: ["a"], dependsOn: [] }],
    };
    expect(() =>
      buildRestoreSql(manifest, () => '{"a":1}\n', {
        rowsPerInsert: 10,
        insertsPerFile: 10,
        onConflict: "fail",
      }),
    ).toThrow(/manifest says 2 rows/);
  });
});
