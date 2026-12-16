import { assertBalanced, runRules } from "@aurelia/core";
import { describe, expect, it } from "vite-plus/test";
import { createTestDb } from "../testing/index.ts";
import { accountsSeedSql } from "./accounts.india.ts";
import { buildDemoSeed, demoSeedSql } from "./demo.ts";
import {
  listContent,
  listMembers,
  listTasks,
  listIdeas,
  listSubscriptions,
  loadContributions,
  loadDashboard,
  loadKpiInputs,
  loadRuleContext,
  getLedgerLines,
  listEntries,
} from "../index.ts";

const AS_OF = "2026-12-16";

async function demoDb(asOf = AS_OF) {
  const t = await createTestDb();
  await t.d1.exec(demoSeedSql(asOf));
  return t;
}

describe("demoSeedSql", () => {
  it("is clearly fake and deterministic", () => {
    const sql = demoSeedSql(AS_OF);
    expect(sql.split("\n")[0]).toBe(
      "-- FAKE DEMO DATA - local development only. Do NOT run against production.",
    );
    expect(demoSeedSql(AS_OF)).toBe(sql);
    expect(demoSeedSql("2026-11-03")).not.toBe(sql);
    expect(sql).toContain("Demo Founder A");
    // Only reserved example domains, no real-looking addresses.
    const emails = sql.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? [];
    expect(emails.length).toBeGreaterThan(0);
    expect(emails.every((e) => e.endsWith("@example.com"))).toBe(true);
  });

  it("applies cleanly to the shim, twice (idempotent), on top of the accounts seed", async () => {
    const { d1 } = await demoDb();
    await d1.exec(demoSeedSql(AS_OF));
    await d1.exec(accountsSeedSql());
    const counts = async (t: string) =>
      (await d1.prepare(`select count(*) as c from ${t}`).first<number>("c"))!;
    expect(await counts("members")).toBe(3);
    expect(await counts("products")).toBe(3);
    expect(await counts("content")).toBe(10);
    expect(await counts("accounts")).toBeGreaterThan(30);
    expect(await counts("ideas")).toBeGreaterThanOrEqual(3);
    expect(await counts("content_metrics_daily")).toBeGreaterThan(300);
  });

  it("builds only balanced entries, in JS and in the database", async () => {
    const seed = buildDemoSeed(AS_OF);
    expect(seed.entries.length).toBeGreaterThan(100);
    for (const e of seed.entries) expect(() => assertBalanced(e.draft)).not.toThrow();

    const { d1 } = await demoDb();
    const unbalanced = await d1
      .prepare(
        "select entry_id, sum(debit_paise) as d, sum(credit_paise) as c from journal_lines group by entry_id having d <> c",
      )
      .all();
    expect(unbalanced.results).toEqual([]);
    const entries = await d1
      .prepare("select count(*) as c from journal_entries")
      .first<number>("c");
    expect(entries).toBe(seed.entries.length);
    const empty = await d1
      .prepare(
        "select count(*) as c from journal_entries e where not exists (select 1 from journal_lines l where l.entry_id = e.id)",
      )
      .first<number>("c");
    expect(empty).toBe(0);
  });

  it("spans about 8 months ending at the as-of month, and never post-dates as-of", async () => {
    const { db } = await demoDb();
    const lines = await getLedgerLines(db);
    const dates = lines.map((l) => l.date).sort();
    expect(dates[0]!.slice(0, 7)).toBe("2026-05");
    expect(dates.at(-1)! <= AS_OF).toBe(true);
    expect(dates.at(-1)!.slice(0, 7)).toBe("2026-12");
    // A mid-month as-of date truncates the current month instead of future-dating.
    const early = await demoDb("2026-12-03");
    const earlyLines = await getLedgerLines(early.db);
    expect(earlyLines.every((l) => l.date <= "2026-12-03")).toBe(true);
  });

  it("covers income, expense groups, capital, a personal expense, reimbursement and Razorpay flows", async () => {
    const { db, d1 } = await demoDb();
    const { entries } = await listEntries(db, { limit: 100, source: "razorpay" });
    expect(entries.some((e) => e.memo.startsWith("Razorpay payment"))).toBe(true);
    expect(entries.some((e) => e.memo.startsWith("Razorpay settlement"))).toBe(true);
    const codes = new Set(
      (
        await d1
          .prepare(
            "select distinct a.code as code from journal_lines l join accounts a on a.id = l.account_id",
          )
          .all<{ code: string }>()
      ).results.map((r) => r.code),
    );
    for (const c of [
      "3000",
      "2000",
      "3100",
      "1100",
      "5400",
      "5000",
      "5010",
      "5100",
      "5110",
      "5200",
      "5300",
      "5500",
      "5600",
      "4000",
      "4010",
      "4020",
      "4100",
    ]) {
      expect(codes.has(c), `account ${c}`).toBe(true);
    }
    expect(
      (await d1
        .prepare(
          "select count(*) as c from payments where journal_entry_id is not null and settled_at is not null",
        )
        .first<number>("c"))! > 0,
    ).toBe(true);
  });

  it("has the people and work data the dashboard needs", async () => {
    const { db } = await demoDb();
    const members = await listMembers(db);
    expect(members.map((m) => [m.name, m.type, m.profitShareBp])).toEqual([
      ["Demo Contractor C", "contractor", 0],
      ["Demo Founder A", "partner", 5000],
      ["Demo Founder B", "partner", 5000],
    ]);
    const tasks = await listTasks(db, { open: true, limit: 100 });
    expect(
      tasks.filter((t) => t.dueOn && t.dueOn >= AS_OF && t.dueOn <= "2026-12-23").length,
    ).toBeGreaterThanOrEqual(3);
    expect(tasks.some((t) => t.recurrence === "monthly:20" && t.title.includes("GSTR-3B"))).toBe(
      true,
    );
    expect((await listContent(db, {})).length).toBe(10);
    expect((await listSubscriptions(db)).length).toBeGreaterThan(20);
    expect((await listIdeas(db)).length).toBeGreaterThanOrEqual(3);
  });
});

describe("loaders on the demo seed", () => {
  it("loadKpiInputs returns sane shapes", async () => {
    const { db } = await demoDb();
    const inputs = await loadKpiInputs(db, AS_OF);
    expect(inputs.asOf).toBe(AS_OF);
    expect(inputs.lines.length).toBeGreaterThan(300);
    expect(inputs.lines.every((l) => l.date <= AS_OF)).toBe(true);
    // Subscriptions, content metrics and work logs arrive pre-aggregated from SQL.
    expect(inputs.subscriptions).toEqual([]);
    expect(inputs.subscriptionAggregates?.activeCount).toBeGreaterThan(5);
    expect(inputs.subscriptionAggregates?.activeMrr).toBeGreaterThan(0);
    expect(inputs.subscriptionAggregates?.churned30).toBeGreaterThanOrEqual(0);
    expect(inputs.content).toHaveLength(10);
    expect(inputs.contentMetrics.length).toBeGreaterThan(0);
    expect(inputs.contentMetrics.length).toBeLessThanOrEqual(10); // one row per content item
    expect(new Set(inputs.contentMetrics.map((m) => m.contentId)).size).toBe(
      inputs.contentMetrics.length,
    );
    expect(inputs.contentMetrics.every((m) => m.date === AS_OF && m.views > 0)).toBe(true);
    expect(inputs.workLogs.length).toBe(3); // one row per member
    expect(inputs.workLogs.every((w) => w.date === AS_OF && w.minutes > 0)).toBe(true);
    // as-of is honoured
    const early = await loadKpiInputs(db, "2026-08-31");
    expect(early.lines.every((l) => l.date <= "2026-08-31")).toBe(true);
    expect(early.lines.length).toBeLessThan(inputs.lines.length);
  });

  it("loadRuleContext feeds runRules without throwing", async () => {
    const { db } = await demoDb();
    const ctx = await loadRuleContext(db, AS_OF);
    expect(ctx.kpis.activeSubs).toBeGreaterThan(5);
    expect(ctx.kpis.mrr).toBeGreaterThan(0);
    expect(ctx.kpis.cash).toBeGreaterThan(0);
    expect(ctx.kpis.revenueFytd).toBeGreaterThan(0);
    expect(ctx.products).toHaveLength(3);
    expect(ctx.memberHours.length).toBe(3);
    expect(ctx.memberHours.every((m) => m.hours > 0)).toBe(true);
    // Not GST registered by default: only TDS obligations are generated.
    expect(ctx.obligations.every((o) => o.category !== "gst")).toBe(true);
    const drafts = runRules(ctx);
    expect(Array.isArray(drafts)).toBe(true);
    for (const d of drafts) expect(d.dedupeKey.length).toBeGreaterThan(0);

    for (const asOf of ["2026-05-20", "2026-08-31", "2026-12-01", "2027-03-31"]) {
      expect(() => runRules(ctx)).not.toThrow();
      const c = await loadRuleContext(db, asOf);
      expect(() => runRules(c)).not.toThrow();
    }
  });

  it("loadRuleContext uses settings for obligations", async () => {
    const { db, d1 } = await demoDb();
    await d1.prepare("update settings set value = 'true' where key = 'gst_registered'").run();
    const ctx = await loadRuleContext(db, "2026-12-16");
    expect(ctx.obligations.some((o) => o.id === "gstr3b:2026-11")).toBe(true);
  });

  it("loadDashboard returns KPIs, 12 FY months, expense groups, insights and focus tasks", async () => {
    const { db } = await demoDb();
    const rules = runRules(await loadRuleContext(db, AS_OF));
    const { upsertInsights } = await import("../queries/insights.ts");
    await upsertInsights(db, rules, "rule");

    const dash = await loadDashboard(db, "2026-27", AS_OF);
    expect(dash.kpis.revenueFytd).toBeGreaterThan(0);
    expect(dash.monthly.map((m) => m.month)).toEqual([
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
      "2027-03",
    ]);
    expect(dash.monthly[0]!.income).toBe(0); // before the demo window
    expect(dash.monthly[8]!.income).toBeGreaterThan(0);
    expect(dash.monthly[11]!.income).toBe(0); // future
    expect(dash.expensesByGroup.length).toBeGreaterThan(4);
    expect(dash.expensesByGroup[0]!.amount).toBeGreaterThanOrEqual(
      dash.expensesByGroup.at(-1)!.amount,
    );
    expect(dash.topInsights.length).toBeLessThanOrEqual(5);
    expect(dash.topInsights.every((i) => i.status === "new")).toBe(true);
    const rank = { critical: 0, warn: 1, info: 2 } as const;
    const ranks = dash.topInsights.map((i) => rank[i.severity]);
    expect([...ranks].sort()).toEqual(ranks);
    expect(dash.focusTasks.length).toBeGreaterThanOrEqual(4);
    expect(dash.focusTasks.every((t) => t.status !== "done" && t.dueOn! <= "2026-12-23")).toBe(
      true,
    );
    expect(dash.focusTasks.some((t) => t.dueOn! < AS_OF)).toBe(true); // overdue is included
    expect(dash.focusTasks.some((t) => t.title.includes("newsletter"))).toBe(true);
  });

  it("loadContributions summarises members for a range", async () => {
    const { db } = await demoDb();
    const rows = await loadContributions(
      db,
      { start: "2026-05-01", end: AS_OF },
      {
        weights: { hours: 1, tasksDone: 1, contentShipped: 1, revenueAttributed: 1 },
      },
    );
    expect(rows).toHaveLength(3);
    const a = rows.find((r) => r.name === "Demo Founder A")!;
    const b = rows.find((r) => r.name === "Demo Founder B")!;
    expect(a.profitShareBp).toBe(5000);
    expect(a.capitalIn).toBe(30_000_000);
    expect(b.capitalIn).toBe(35_000_000);
    expect(b.expensesPaidPersonally).toBe(650_000);
    expect(b.reimbursableOutstanding).toBe(650_000);
    expect(a.reimbursableOutstanding).toBe(0);
    expect(a.hours).toBeGreaterThan(50);
    expect(a.tasksDoneTotal + b.tasksDoneTotal).toBeGreaterThan(3);
    expect(rows.every((r) => typeof r.weightedScore === "number")).toBe(true);
    const narrow = await loadContributions(db, { start: AS_OF, end: AS_OF });
    expect(narrow.reduce((acc, r) => acc + r.hours, 0)).toBeLessThan(24);
  });
});
