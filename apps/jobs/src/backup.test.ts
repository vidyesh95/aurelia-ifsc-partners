import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { demoSeedSql } from "@aurelia/db";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CRON_WEEKLY_BACKUP } from "./crons.ts";
import {
  BACKUP_CAPACITY_ROWS,
  BACKUP_STATE_KEY,
  BACKUP_WINDOW_TICKS,
  backupHealthDraft,
  DEFAULT_BACKUP_BUDGET,
  lastEndedBackupMonday,
  runBackup,
  runBackupToCompletion,
  type BackupDb,
} from "./backup.ts";
import { b2Store } from "@aurelia/db/blob";
import { FakeBlobStore } from "./test-helpers.ts";

const NOW = new Date("2026-12-14T22:00:00Z"); // Monday 03:30 IST
const DATE = "2026-12-15";
let d1: TestD1;
let r2: FakeBlobStore;

beforeEach(async () => {
  ({ d1 } = await createTestDb());
  await d1.exec(demoSeedSql(DATE));
  r2 = new FakeBlobStore();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

type Manifest = {
  date: string;
  migrations: Array<{ id: number | string; name: string }>;
  tables: Array<{
    name: string;
    rows: number;
    files: string[];
    columns: string[];
    dependsOn: string[];
  }>;
};
const manifest = (): Manifest => JSON.parse(r2.text(`backups/${DATE}/manifest.json`));
const ndjson = (m: Manifest["tables"][number]): Array<Record<string, unknown>> =>
  m.files
    .flatMap((f) => r2.text(f).split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const sqliteCount = (table: string): number =>
  Number((d1.sqlite.prepare(`select count(*) as c from "${table}"`).get() as { c: number }).c);

describe("runBackup", () => {
  it("dumps every application table to NDJSON with a manifest (generous budget)", async () => {
    const r = await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    expect(r).toMatchObject({ status: "done", date: DATE, ticks: 1 });

    const m = manifest();
    const names = m.tables.map((t) => t.name);
    for (const t of [
      "journal_entries",
      "journal_lines",
      "members",
      "accounts",
      "settings",
      "payments",
    ]) {
      expect(names).toContain(t);
    }
    expect(names.some((n) => n.startsWith("sqlite_") || n.startsWith("_cf_"))).toBe(false);
    expect(names).not.toContain("d1_migrations");

    for (const t of m.tables) {
      expect(t.rows).toBe(sqliteCount(t.name) - (t.name === "settings" ? 1 : 0));
      expect(ndjson(t)).toHaveLength(t.rows);
      for (const f of t.files) expect(r2.objects.has(f)).toBe(true);
    }
    // First file keeps the plain `<table>.ndjson` name.
    expect(m.tables.find((t) => t.name === "members")!.files[0]).toBe(
      `backups/${DATE}/members.ndjson`,
    );
    // Real data round-trips.
    const members = ndjson(m.tables.find((t) => t.name === "members")!);
    expect(members[0]).toHaveProperty("email");
  });

  it("omits generated columns and records FK dependencies for restores", async () => {
    await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    const ideas = manifest().tables.find((t) => t.name === "ideas")!;
    expect(ideas.columns).not.toContain("score");
    expect(ndjson(ideas)[0]).not.toHaveProperty("score");
    expect(ndjson(ideas)[0]).not.toHaveProperty("__rowid");
    expect(manifest().tables.find((t) => t.name === "journal_lines")!.dependsOn).toEqual(
      expect.arrayContaining(["journal_entries", "accounts"]),
    );
  });

  it("never dumps its own cursor row", async () => {
    await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    const settings = ndjson(manifest().tables.find((t) => t.name === "settings")!);
    expect(settings.map((s) => s.key)).not.toContain(BACKUP_STATE_KEY);
  });

  it("lists applied migrations when d1_migrations exists", async () => {
    await d1.exec(
      "create table d1_migrations (id integer primary key autoincrement, name text unique, applied_at text default 'now'); insert into d1_migrations (name) values ('0000_init.sql'), ('0001_more.sql');",
    );
    await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    expect(manifest().migrations).toEqual([
      { id: 1, name: "0000_init.sql" },
      { id: 2, name: "0001_more.sql" },
    ]);
    expect(manifest().tables.map((t) => t.name)).not.toContain("d1_migrations");
  });

  it("writes an empty object for empty tables so every table is present", async () => {
    await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    const empty = manifest().tables.find((t) => t.rows === 0)!;
    expect(empty).toBeDefined();
    expect(r2.text(empty.files[0]!)).toBe("");
  });

  it("spreads work over many small ticks within the op budget and loses no rows", async () => {
    // Count D1 + R2 calls per tick (the free plan caps subrequests per invocation).
    let ops = 0;
    const counting: BackupDb = {
      prepare: (sql) => {
        ops++;
        return d1.prepare(sql) as never;
      },
    };
    const counted = new Proxy(r2, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" && ["put", "list", "delete"].includes(String(prop))
          ? (...args: unknown[]) => {
              ops++;
              return v.apply(target, args);
            }
          : v;
      },
    });
    const budget = { maxRows: 200, maxOps: DEFAULT_BACKUP_BUDGET.maxOps, pageSize: 150 };
    let ticks = 0;
    for (;;) {
      ops = 0;
      const r = await runBackup(counting, counted, NOW, budget);
      ticks++;
      expect(ops).toBeLessThanOrEqual(budget.maxOps);
      if (r.status === "done") break;
      expect(ticks).toBeLessThan(500);
    }
    expect(ticks).toBeGreaterThan(3);

    const m = manifest();
    const lines = m.tables.find((t) => t.name === "journal_lines")!;
    expect(lines.files.length).toBeGreaterThan(1);
    expect(lines.files[1]).toBe(`backups/${DATE}/journal_lines.part-0002.ndjson`);
    for (const t of m.tables) {
      expect(ndjson(t)).toHaveLength(t.rows);
      expect(t.rows).toBe(sqliteCount(t.name) - (t.name === "settings" ? 1 : 0));
    }
    // Each page (one R2 object) stays within the row budget.
    for (const f of lines.files) {
      expect(r2.text(f).split("\n").filter(Boolean).length).toBeLessThanOrEqual(150);
    }
  });

  it("makes at most maxOps B2 requests per tick with the default budget (free plan: 50)", async () => {
    let requests = 0;
    const store = b2Store(
      {
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
        bucket: "b",
        keyId: "id",
        applicationKey: "key",
      },
      {
        fetch: (async (req: Request) => {
          requests++;
          return req.method === "GET"
            ? new Response("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")
            : new Response(null, { status: 200 });
        }) as unknown as typeof fetch,
      },
    );
    let worst = 0;
    for (let tick = 0; tick < 500; tick++) {
      requests = 0;
      const r = await runBackup(d1, store, NOW); // default budget
      worst = Math.max(worst, requests);
      if (r.status === "done") break;
    }
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(DEFAULT_BACKUP_BUDGET.maxOps);
    expect(DEFAULT_BACKUP_BUDGET.maxOps).toBeLessThan(50);
  });

  it("is a cheap no-op once today's backup is complete", async () => {
    await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    const puts = r2.calls.put;
    const again = await runBackup(d1, r2, new Date("2026-12-14T22:03:00Z"));
    expect(again).toMatchObject({ status: "done", alreadyDone: true });
    expect(r2.calls.put).toBe(puts);
    expect(r2.calls.list).toBe(1);
  });

  it("resumes where it left off after a restart (same objects, no duplicates)", async () => {
    const budget = { maxRows: 100, maxOps: 40, pageSize: 100 };
    await runBackup(d1, r2, NOW, budget);
    await runBackup(d1, r2, NOW, budget);
    const midway = r2.objects.size;
    expect(midway).toBeGreaterThan(0);
    const finished = await runBackupToCompletion(d1, r2, NOW, budget);
    expect(finished.status).toBe("done");
    const keys = [...r2.objects.keys()];
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of manifest().tables) expect(ndjson(t)).toHaveLength(t.rows);
  });

  it("starts fresh when the saved cursor belongs to an earlier date", async () => {
    await runBackup(d1, r2, new Date("2026-12-07T22:00:00Z"), {
      maxRows: 10,
      maxOps: 40,
      pageSize: 10,
    });
    const r = await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    expect(r.date).toBe(DATE);
    expect(manifest().date).toBe(DATE);
  });

  it("prunes backups older than 84 days and leaves everything else", async () => {
    // cutoff = 2026-12-15 - 84 days = 2026-09-22 (that day is kept)
    for (const d of ["2026-01-05", "2026-09-21", "2026-09-22", "2026-12-08"]) {
      await r2.put(`backups/${d}/manifest.json`, "{}");
      await r2.put(`backups/${d}/members.ndjson`, "");
    }
    await r2.put("receipts/2020/keep.pdf", "x");
    const r = await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    expect(r.pruned).toBe(4);
    const keys = [...r2.objects.keys()];
    expect(keys.filter((k) => k.startsWith("backups/2026-01-05/"))).toEqual([]);
    expect(keys.filter((k) => k.startsWith("backups/2026-09-21/"))).toEqual([]);
    expect(keys.filter((k) => k.startsWith("backups/2026-09-22/"))).toHaveLength(2);
    expect(keys.filter((k) => k.startsWith("backups/2026-12-08/"))).toHaveLength(2);
    expect(keys).toContain("receipts/2020/keep.pdf");
    expect(keys).toContain(`backups/${DATE}/manifest.json`);
  });

  it("prunes across paginated listings", async () => {
    for (let i = 0; i < 25; i++) await r2.put(`backups/2025-01-01/t${i}.ndjson`, "");
    const origList = r2.list.bind(r2);
    r2.list = (o) => origList({ ...o, limit: 10 });
    const r = await runBackupToCompletion(d1, r2, NOW, { maxRows: 1_000_000, maxOps: 1000 });
    expect(r.pruned).toBe(25);
    expect([...r2.objects.keys()].some((k) => k.startsWith("backups/2025-01-01/"))).toBe(false);
  });
});

describe("backup window and capacity", () => {
  it("runs every minute for 3 hours on Sunday UTC (Monday 02:30-05:29 IST): 180 ticks", () => {
    expect(CRON_WEEKLY_BACKUP).toBe("* 21-23 * * SUN");
    const [minute, hours, dom, month, dow] = CRON_WEEKLY_BACKUP.split(" ") as [
      string,
      string,
      string,
      string,
      string,
    ];
    const [fromHour, toHour] = hours.split("-").map(Number) as [number, number];
    expect([minute, dom, month, dow]).toEqual(["*", "*", "*", "SUN"]);
    expect((toHour - fromHour + 1) * 60).toBe(BACKUP_WINDOW_TICKS);
    expect(BACKUP_WINDOW_TICKS).toBe(180);
    expect(DEFAULT_BACKUP_BUDGET.maxRows).toBeLessThanOrEqual(500);
    expect(BACKUP_CAPACITY_ROWS).toBe(90_000); // 180 x 500 rows per week
    // First and last tick in IST.
    expect(
      new Date("2026-12-13T21:00:00Z").toLocaleTimeString("en-GB", {
        timeZone: "Asia/Kolkata",
        hour12: false,
      }),
    ).toBe("02:30:00");
    expect(
      new Date("2026-12-13T23:59:00Z").toLocaleTimeString("en-GB", {
        timeZone: "Asia/Kolkata",
        hour12: false,
      }),
    ).toBe("05:29:00");
  });

  it("never serialises more than 500 rows in one tick, and a finished tick is one read", async () => {
    let ticks = 0;
    let finished = false;
    while (!finished && ticks < 200) {
      ticks++;
      const before = sqliteCount("audit_log");
      const r = await runBackup(d1, r2, NOW);
      expect(before).toBe(sqliteCount("audit_log")); // the backup never writes business tables
      finished = r.status === "done";
    }
    expect(finished).toBe(true);
    expect(ticks).toBeLessThanOrEqual(BACKUP_WINDOW_TICKS);
    const total = Object.values(manifest().tables).reduce((a, t) => a + t.rows, 0);
    expect(Math.ceil(total / DEFAULT_BACKUP_BUDGET.maxRows)).toBeLessThanOrEqual(ticks);
    d1.resetQueryCount();
    r2.calls.put = 0;
    expect((await runBackup(d1, r2, new Date(NOW.getTime() + 60_000))).alreadyDone).toBe(true);
    expect(d1.queryCount).toBe(1);
    expect(r2.calls.put).toBe(0);
  });
});

describe("backup health", () => {
  const MONDAY = "2026-12-14";
  it("finds the Monday of the latest window that has ended", () => {
    expect(lastEndedBackupMonday(new Date("2026-12-13T20:30:00Z"))).toBe("2026-12-07"); // before window
    expect(lastEndedBackupMonday(new Date("2026-12-13T23:59:59Z"))).toBe("2026-12-07"); // in window
    expect(lastEndedBackupMonday(new Date("2026-12-14T00:00:00Z"))).toBe(MONDAY); // just ended
    expect(lastEndedBackupMonday(new Date("2026-12-15T20:30:00Z"))).toBe(MONDAY); // Tue 02:00 IST
    expect(lastEndedBackupMonday(new Date("2026-12-20T23:00:00Z"))).toBe(MONDAY); // Sunday
  });

  const state = (date: string, stage: string) => JSON.stringify({ v: 1, date, stage, tables: [] });
  const AFTER = new Date("2026-12-15T20:30:00Z"); // the Tuesday 02:00 IST daily run

  it("is quiet when the newest backup has its manifest, or there is none yet", () => {
    expect(backupHealthDraft(null, AFTER)).toBeNull();
    expect(backupHealthDraft(state(MONDAY, "done"), AFTER)).toBeNull();
    expect(backupHealthDraft(state(MONDAY, "prune"), AFTER)).toBeNull(); // manifest written
  });

  it("warns when the newest backup has no manifest, is from an older week, or is unreadable", () => {
    for (const raw of [
      state(MONDAY, "dump"),
      state(MONDAY, "manifest"),
      state("2026-12-07", "done"),
      "{not json",
    ]) {
      expect(backupHealthDraft(raw, AFTER)).toMatchObject({
        severity: "warn",
        title: "Last weekly backup did not finish",
        dedupeKey: `backup_incomplete:${MONDAY}`,
      });
    }
    // Before this week's window has ended, last week's finished backup is still current.
    expect(
      backupHealthDraft(state("2026-12-07", "done"), new Date("2026-12-13T20:30:00Z")),
    ).toBeNull();
  });

  it("is raised by the daily job exactly once per window", async () => {
    const { runDaily } = await import("./daily.ts");
    const { createDb } = await import("@aurelia/db");
    const db = createDb(d1);
    await d1
      .prepare(
        "insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
      )
      .bind(BACKUP_STATE_KEY, state(MONDAY, "dump"))
      .run();
    const titles = async () =>
      (
        (
          await d1
            .prepare("select title from insights where title = 'Last weekly backup did not finish'")
            .all()
        ).results as unknown[]
      ).length;
    await runDaily(db, "2026-12-15", AFTER);
    expect(await titles()).toBe(1);
    await runDaily(db, "2026-12-15", AFTER);
    expect(await titles()).toBe(1);
    // A finished backup raises nothing in a later window.
    await d1.prepare("delete from insights").run();
    await d1
      .prepare("update settings set value = ? where key = ?")
      .bind(state("2026-12-21", "done"), BACKUP_STATE_KEY)
      .run();
    await runDaily(db, "2026-12-22", new Date("2026-12-22T20:30:00Z"));
    expect(await titles()).toBe(0);
  });
});
