import { INDIA_DEFAULT_ACCOUNTS } from "@aurelia/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { createTestDb, applyMigrations, listMigrationFiles } from "./testing/index.ts";
import type { TestD1 } from "./testing/index.ts";

let d1: TestD1;

beforeEach(async () => {
  ({ d1 } = await createTestDb());
});

const insertEntry = (id = "e1", date = "2026-12-01") =>
  d1
    .prepare("insert into journal_entries (id, date, memo, source) values (?, ?, 'm', 'manual')")
    .bind(id, date)
    .run();

const insertLine = (
  id: string,
  debit: number,
  credit: number,
  accountId = "acc_1000",
  date = "2026-12-01",
) =>
  d1
    .prepare(
      "insert into journal_lines (id, entry_id, date, account_id, debit_paise, credit_paise) values (?, 'e1', ?, ?, ?, ?)",
    )
    .bind(id, date, accountId, debit, credit)
    .run();

describe("migrations", () => {
  it("apply cleanly and are flat SQL files (no --pattern needed)", async () => {
    const files = listMigrationFiles();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/migrations\/0000_[a-z_]+\.sql$/);
    expect(files[1]).toMatch(/migrations\/0001_[a-z_]+\.sql$/);
    const tables = await d1
      .prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'")
      .all<{ name: string }>();
    const names = tables.results.map((t) => t.name);
    for (const t of [
      "settings",
      "members",
      "accounts",
      "counterparties",
      "products",
      "journal_entries",
      "journal_lines",
      "budgets",
      "payments",
      "subscriptions",
      "projects",
      "tasks",
      "work_logs",
      "contributions",
      "content",
      "content_metrics_daily",
      "kpi_snapshots",
      "insights",
      "ideas",
      "imports",
      "audit_log",
    ]) {
      expect(names).toContain(t);
    }
  });

  it("cannot be applied twice (guard against accidental re-run)", async () => {
    await expect(applyMigrations(d1)).rejects.toThrow(/already exists/);
  });

  it("seeds the India chart of accounts with acc_<code> ids and default settings", async () => {
    const rows = await d1
      .prepare("select id, code from accounts")
      .all<{ id: string; code: string }>();
    expect(rows.results).toHaveLength(INDIA_DEFAULT_ACCOUNTS.length);
    expect(rows.results.every((r) => r.id === `acc_${r.code}`)).toBe(true);
    const gst = await d1
      .prepare("select value from settings where key = 'gst_registered'")
      .first("value");
    expect(gst).toBe("false");
  });
});

describe("constraints", () => {
  it("rejects a negative debit", async () => {
    await insertEntry();
    await expect(insertLine("l1", -5, 0)).rejects.toThrow(/CHECK constraint failed/);
  });

  it("rejects a line with both debit and credit, or neither", async () => {
    await insertEntry();
    await expect(insertLine("l1", 100, 100)).rejects.toThrow(/CHECK constraint failed/);
    await expect(insertLine("l2", 0, 0)).rejects.toThrow(/CHECK constraint failed/);
    await insertLine("l3", 100, 0);
    await insertLine("l4", 0, 100);
  });

  it("enforces foreign keys and cascades line deletes with their entry", async () => {
    await insertEntry();
    await expect(insertLine("l1", 100, 0, "acc_missing")).rejects.toThrow(/FOREIGN KEY/);
    await insertLine("l1", 100, 0);
    await d1.prepare("delete from journal_entries where id = 'e1'").run();
    expect(await d1.prepare("select count(*) as c from journal_lines").first("c")).toBe(0);
  });

  it("validates enum and date formats", async () => {
    await expect(
      d1
        .prepare(
          "insert into journal_entries (id, date, memo, source) values ('x','2026-12-01','m','bogus')",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(insertEntry("y", "12/01/2026")).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      d1
        .prepare(
          "insert into members (id,name,email,role,type) values ('m','n','A@B.COM','owner','partner')",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      d1
        .prepare(
          "insert into members (id,name,email,role,type,profit_share_bp) values ('m','n','a@b.com','owner','partner',10001)",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("allows at most one reversal per entry", async () => {
    await insertEntry("e1");
    await insertEntry("r1");
    await insertEntry("r2");
    await d1.prepare("update journal_entries set reverses_entry_id = 'e1' where id = 'r1'").run();
    await expect(
      d1.prepare("update journal_entries set reverses_entry_id = 'e1' where id = 'r2'").run(),
    ).rejects.toThrow(/UNIQUE/);
  });

  it("computes the idea score as a generated column", async () => {
    await d1
      .prepare(
        "insert into ideas (id, title, category, impact, confidence, ease) values ('i1','t','cost',3,4,5)",
      )
      .run();
    expect(await d1.prepare("select score from ideas where id='i1'").first("score")).toBe(60);
    await expect(
      d1
        .prepare(
          "insert into ideas (id,title,category,impact,confidence,ease) values ('i2','t','cost',11,1,1)",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(d1.prepare("update ideas set score = 1 where id='i1'").run()).rejects.toThrow(
      /generated/i,
    );
  });

  it("creates the reporting indexes", async () => {
    const idx = await d1
      .prepare("select name from sqlite_master where type='index' and tbl_name='journal_lines'")
      .all<{ name: string }>();
    const names = idx.results.map((i) => i.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "journal_lines_account_date_idx",
        "journal_lines_date_idx",
        "journal_lines_member_idx",
        "journal_lines_product_idx",
        "journal_lines_entry_idx",
      ]),
    );
  });
});
