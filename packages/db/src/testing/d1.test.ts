import { describe, expect, it } from "vite-plus/test";
import { createTestD1 } from "./d1.ts";

describe("createTestD1 shim", () => {
  it("binds booleans as 0/1 and returns D1-shaped results", async () => {
    const d1 = createTestD1();
    await d1.exec("create table t (id integer primary key, flag integer, name text)");
    const run = await d1.prepare("insert into t (flag, name) values (?, ?)").bind(true, "a").run();
    expect(run.success).toBe(true);
    expect(run.results).toEqual([]);
    expect(run.meta).toMatchObject({ changes: 1, last_row_id: 1, changed_db: true });
    expect(typeof run.meta.duration).toBe("number");

    const all = await d1.prepare("select * from t").all();
    expect(all.results).toEqual([{ id: 1, flag: 1, name: "a" }]);
    expect(all.success).toBe(true);
    expect(await d1.prepare("select name from t where id = ?").bind(1).first("name")).toBe("a");
    expect(await d1.prepare("select * from t where id = ?").bind(99).first()).toBeNull();
    await expect(d1.prepare("select name from t").first("nope")).rejects.toThrow(/No such column/);
  });

  it("raw() returns arrays, optionally with column names first", async () => {
    const d1 = createTestD1();
    await d1.exec("create table t (a integer, b text); insert into t values (1, 'x'), (2, 'y');");
    expect(await d1.prepare("select a, b from t order by a").raw()).toEqual([
      [1, "x"],
      [2, "y"],
    ]);
    expect(await d1.prepare("select a, b from t order by a").raw({ columnNames: true })).toEqual([
      ["a", "b"],
      [1, "x"],
      [2, "y"],
    ]);
  });

  it("rejects undefined binds like D1", async () => {
    const d1 = createTestD1();
    await d1.exec("create table t (a text)");
    await expect(d1.prepare("insert into t values (?)").bind(undefined).run()).rejects.toThrow(
      /D1_TYPE_ERROR.*undefined/,
    );
  });

  it("stores integer params as INTEGER (not REAL)", async () => {
    const d1 = createTestD1();
    expect(await d1.prepare("select typeof(?) as t").bind(5).first("t")).toBe("integer");
    expect(await d1.prepare("select typeof(?) as t").bind(5.5).first("t")).toBe("real");
    expect(await d1.prepare("select ? as v").bind(null).first("v")).toBeNull();
  });

  it("batch is atomic: a failing statement rolls everything back", async () => {
    const d1 = createTestD1();
    await d1.exec("create table t (id integer primary key)");
    await expect(
      d1.batch([
        d1.prepare("insert into t values (1)"),
        d1.prepare("insert into t values (2)"),
        d1.prepare("insert into t values (1)"),
      ]),
    ).rejects.toThrow(/UNIQUE/);
    expect(await d1.prepare("select count(*) as c from t").first("c")).toBe(0);

    const ok = await d1.batch([
      d1.prepare("insert into t values (1)"),
      d1.prepare("select * from t"),
    ]);
    expect(ok).toHaveLength(2);
    expect(ok[1]!.results).toEqual([{ id: 1 }]);
  });

  it("enforces foreign keys", async () => {
    const d1 = createTestD1();
    await d1.exec(
      "create table p (id integer primary key); create table c (pid integer references p(id));",
    );
    await expect(d1.prepare("insert into c values (7)").run()).rejects.toThrow(/FOREIGN KEY/);
    expect(await d1.prepare("pragma foreign_keys").first("foreign_keys")).toBe(1);
  });
});
