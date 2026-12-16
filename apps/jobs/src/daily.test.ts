import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { demoSeedSql, latestKpiSnapshots, listInsights, type Db } from "@aurelia/db";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { runDaily } from "./daily.ts";

const AS_OF = "2026-12-15";
let db: Db;
let d1: TestD1;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  await d1.exec(demoSeedSql(AS_OF));
});

const count = async (table: string): Promise<number> =>
  Number(
    ((await d1.prepare(`select count(*) as c from ${table}`).all()).results[0] as { c: number }).c,
  );

describe("runDaily", () => {
  it("writes KPI snapshots and rule insights for the demo seed", async () => {
    const before = await count("insights");
    const r = await runDaily(db, AS_OF);
    expect(r.snapshots).toBeGreaterThan(10);
    expect(await count("kpi_snapshots")).toBe(r.snapshots);
    expect(await count("insights")).toBe(before + r.insights);
    const latest = await latestKpiSnapshots(db);
    expect(latest?.date).toBe(AS_OF);
    expect(latest?.values).toHaveProperty("revenueFytd");
    expect(latest?.values.revenueFytd).toBeGreaterThan(0);
    const rule = (await listInsights(db, { limit: 200 })).filter((i) => i.source === "rule");
    expect(rule.length).toBeGreaterThanOrEqual(r.insights);
  });

  it("is idempotent: a rerun adds no insights and no duplicate snapshots", async () => {
    const first = await runDaily(db, AS_OF);
    const insights = await count("insights");
    const snapshots = await count("kpi_snapshots");
    const second = await runDaily(db, AS_OF);
    expect(second.insights).toBe(0);
    expect(second.snapshots).toBe(first.snapshots);
    expect(await count("insights")).toBe(insights);
    expect(await count("kpi_snapshots")).toBe(snapshots);
  });

  it("keeps one snapshot row set per day", async () => {
    await runDaily(db, AS_OF);
    await runDaily(db, "2026-12-16");
    const days = (await d1.prepare("select distinct date from kpi_snapshots order by date").all())
      .results as Array<{ date: string }>;
    expect(days.map((d) => d.date)).toEqual([AS_OF, "2026-12-16"]);
  });

  it("works on an empty database", async () => {
    const empty = await createTestDb();
    const r = await runDaily(empty.db, AS_OF);
    expect(r.snapshots).toBeGreaterThan(0);
  });
});
