import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createTestDb } from "../testing/index.ts";
import { accountsSeedSql } from "./accounts.india.ts";
import { LOCAL_DB_ID } from "./apply-local.ts";
import { demoSeedSql } from "./demo.ts";
import { chunkStatements, insertSql, splitSqlStatements, sqlStr } from "./sql.ts";

describe("sql helpers", () => {
  it("escapes strings and encodes rows", () => {
    expect(sqlStr("O'Brien; DROP")).toBe("'O''Brien; DROP'");
    expect(sqlStr(null)).toBe("NULL");
    expect(insertSql("t", { a: "x'y", b: 3, c: true, d: null }, { orIgnore: true })).toBe(
      "INSERT OR IGNORE INTO t (a, b, c, d) VALUES ('x''y', 3, 1, NULL);",
    );
  });

  it("splits scripts on semicolons outside strings and drops comments", () => {
    const script =
      "-- hi; there\nINSERT INTO t VALUES ('a;b', 'it''s');\n\nSELECT 1;\n-- trailing\n";
    expect(splitSqlStatements(script)).toEqual([
      "INSERT INTO t VALUES ('a;b', 'it''s')",
      "SELECT 1",
    ]);
  });

  it("chunks statements under the size limit and re-joins them losslessly", () => {
    const statements = Array.from(
      { length: 50 },
      (_, i) => `INSERT INTO t VALUES (${i}, '${"x".repeat(900)}')`,
    );
    const chunks = chunkStatements(statements, 10_000);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => Buffer.byteLength(c) <= 10_000)).toBe(true);
    expect(chunks.flatMap((c) => splitSqlStatements(c))).toEqual(statements);
    expect(() => chunkStatements(["x".repeat(200)], 100)).toThrow(RangeError);
  });

  it("splits the real seeds into statements that all fit D1's 100 KB limit", () => {
    for (const script of [accountsSeedSql(), demoSeedSql("2026-12-16")]) {
      const statements = splitSqlStatements(script);
      expect(statements.length).toBeGreaterThan(30);
      expect(Math.max(...statements.map((s) => Buffer.byteLength(s)))).toBeLessThan(60_000);
    }
  });

  it("chunked demo seed applies to the shim exactly like the raw script", async () => {
    const { d1 } = await createTestDb();
    for (const chunk of chunkStatements(splitSqlStatements(demoSeedSql("2026-12-16")))) {
      await d1.exec(chunk);
    }
    expect(await d1.prepare("select count(*) as c from members").first("c")).toBe(3);
  });
});

describe("local database wiring", () => {
  it("keeps the root db:*:local scripts in sync with LOCAL_DB_ID", () => {
    const root = join(import.meta.dirname, "../../../../package.json");
    const scripts = JSON.parse(readFileSync(root, "utf8")).scripts as Record<string, string>;
    expect(scripts["db:migrate:local"]).toContain(`d1 migrations apply ${LOCAL_DB_ID} --local`);
    expect(scripts["db:migrate:local"]).toContain("--dir packages/db/migrations");
    expect(scripts["db:generate"]).toBe("pnpm --filter @aurelia/db generate");
    expect(LOCAL_DB_ID).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
