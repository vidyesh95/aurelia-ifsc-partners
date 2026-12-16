import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { demoSeedSql } from "../seed/demo.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import { createIdea, upsertInsights } from "./insights.ts";
import {
  addDays,
  aggregateSubscriptions,
  allocate,
  computeKpis,
  DEFAULT_REVENUE_SPLIT,
  expensesByGroup,
  fyMonths,
  fyOf,
  fyRange,
  income,
  inRange,
  last30d,
  monthlyPnl,
  parseRupees,
  runRules,
  type KpiInputs,
  type SubscriptionInput,
} from "@aurelia/core";
import {
  getLedgerLines,
  getMonthlyLedgerLines,
  listAccounts,
  postEntry,
  reverseEntry,
  toAccountDef,
} from "./finance.ts";
import { createContent } from "./content.ts";
import {
  attributeContentRevenue,
  loadContributions,
  loadDashboard,
  loadDigestPayload,
  loadKpiInputs,
  loadKpis,
  loadRuleContext,
  loadSubscriptionAggregates,
  scrubDigestText,
} from "./loaders.ts";
import { createMember } from "./members.ts";
import { createProduct } from "./catalog.ts";

const AS_OF = "2026-12-15";
let db: Db;
let d1: TestD1;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  await d1.exec(demoSeedSql(AS_OF));
});

describe("loadDigestPayload", () => {
  it("returns aggregates for the demo seed", async () => {
    const p = await loadDigestPayload(db, AS_OF);
    expect(p.asOf).toBe(AS_OF);
    expect(p.monthly).toHaveLength(6);
    expect(p.monthly.at(-1)?.partialMonth).toBe(true);
    expect(p.kpis.revenueFytd?.unit).toBe("rupees");
    expect(p.kpis.costGrowthByGroupMoM).toBeUndefined();
    expect(p.content.publishedByKind.free + p.content.publishedByKind.premium).toBeGreaterThan(0);
    expect(p.content.last30Days.views).toBeGreaterThan(0);
  });

  it("contains no PII: no emails, member names or Razorpay ids", async () => {
    // Humans type free text into titles; it must be scrubbed before it leaves the system.
    await createIdea(
      db,
      {
        title: "Ask Demo Founder A (a@example.com) about pay_demo_00001 refunds",
        category: "ops",
        impact: 5,
        confidence: 5,
        ease: 5,
      },
      { actorId: null },
    );
    await upsertInsights(
      db,
      [
        {
          severity: "warn",
          title: "Check sub_demo_0001 for demo_cfo@example.com",
          body: "Body is never included",
          metrics: {},
          dedupeKey: "t:1",
        },
      ],
      "ai",
    );
    const payload = await loadDigestPayload(db, AS_OF);
    const json = JSON.stringify(payload);
    expect(json).not.toContain("@");
    expect(json).not.toMatch(/\b(pay|sub|rfnd|setl)_[A-Za-z0-9]{6,}/);
    const members = (await d1.prepare("select name, email from members").all()).results as Array<{
      name: string;
      email: string;
    }>;
    expect(members.length).toBeGreaterThan(0);
    for (const m of members) {
      expect(json).not.toContain(m.name);
      expect(json).not.toContain(m.email);
    }
    expect(json).not.toContain("Body is never included");
    expect(payload.openIdeas.some((i) => i.title.includes("[team member]"))).toBe(true);
    expect(payload.openInsights.some((i) => i.source === "ai")).toBe(true);
  });
});

describe("loadRuleContext aggregate option", () => {
  it("gives identical KPIs and insights with far fewer ledger rows", async () => {
    const full = await loadRuleContext(db, AS_OF);
    const lean = await loadRuleContext(db, AS_OF, { aggregate: true });
    expect(lean.kpis).toEqual(full.kpis);
    expect(runRules(lean)).toEqual(runRules(full));
    expect(lean.inputs.lines.length).toBeLessThan(full.inputs.lines.length);
  });
});

describe("scrubDigestText", () => {
  it("removes emails, Razorpay ids and member names", () => {
    expect(scrubDigestText("Mail x.y@z.in re pay_AbC123xyz", [])).toBe("Mail [removed] re [id]");
    expect(scrubDigestText("Pair with priya sharma on this", ["Priya Sharma", "Al"])).toBe(
      "Pair with [team member] on this",
    );
  });
});

/** IST calendar date of a stored date or UTC timestamp, written independently of the loaders. */
function istDay(value: string): string {
  if (value.length === 10) return value;
  return new Date(Date.parse(value) + 330 * 60_000).toISOString().slice(0, 10);
}

async function rawRows<T>(sqlText: string, ...params: string[]): Promise<T[]> {
  return (
    await d1
      .prepare(sqlText)
      .bind(...params)
      .all()
  ).results as T[];
}

/**
 * KPI inputs built the pre-optimisation way, with none of the loader code on the path: raw
 * ledger lines, one row per subscriber, per content metric day, per work log. Subscriptions and
 * content come straight from SQL rows converted here.
 */
async function referenceInputs(asOf: string): Promise<KpiInputs> {
  const window = last30d(asOf);
  const fyStart = fyRange(fyOf(asOf)).start;
  const subs = await rawRows<{
    id: string;
    status: SubscriptionInput["status"];
    mrr_paise: number;
    started_at: string | null;
    created_at: string;
    cancelled_at: string | null;
  }>(
    "select id, status, mrr_paise, started_at, created_at, cancelled_at from subscriptions where status <> 'pending'",
  );
  const metrics = await rawRows<{
    content_id: string;
    date: string;
    views: number;
    site_clicks: number;
  }>(
    "select content_id, date, views, site_clicks from content_metrics_daily where date >= ? and date <= ?",
    window.start,
    asOf,
  );
  const contentRows = await rawRows<{
    id: string;
    kind: "free" | "premium";
    published_at: string | null;
  }>("select id, kind, published_at from content");
  const logs = await rawRows<{ member_id: string; date: string; minutes: number }>(
    "select member_id, date, minutes from work_logs where date >= ? and date <= ?",
    fyStart,
    asOf,
  );
  return {
    lines: await getLedgerLines(db, { end: asOf }),
    asOf,
    subscriptions: subs.map((r) => ({
      id: r.id,
      status: r.status,
      mrr: r.mrr_paise,
      startedAt: istDay(r.started_at ?? r.created_at),
      cancelledAt: r.cancelled_at ? istDay(r.cancelled_at) : null,
    })),
    contentMetrics: metrics.map((m) => ({
      contentId: m.content_id,
      date: m.date,
      views: m.views,
      siteClicks: m.site_clicks,
    })),
    content: contentRows.map((c) => ({
      id: c.id,
      kind: c.kind,
      publishedAt: c.published_at ? istDay(c.published_at) : null,
    })),
    workLogs: logs.map((w) => ({ memberId: w.member_id, date: w.date, minutes: w.minutes })),
  };
}

async function referenceDashboard(_db: Db, fy: string, asOf: string) {
  const inputs = await referenceInputs(asOf);
  const accountRows = await listAccounts(db, { includeInactive: true });
  return {
    kpis: computeKpis(inputs, accountRows.map(toAccountDef)),
    monthly: monthlyPnl(inputs.lines, fyMonths(fy)),
    expensesByGroup: expensesByGroup(inputs.lines, fyRange(fy)),
  };
}

describe("loadDashboard", () => {
  const cases: Array<[string, string]> = [
    ["2026-27", "2026-12-15"],
    ["2026-27", "2026-12-01"], // first day of a month
    ["2026-27", "2026-10-31"], // last day of a month
    ["2026-27", "2026-04-20"], // burn window reaches into the previous FY
    ["2026-27", "2027-03-31"], // end of FY, future of the demo data
    ["2025-26", "2026-03-31"], // previous FY
    ["2024-25", "2025-03-31"], // before any data
  ];

  it.each(cases)("matches the full-ledger computation for %s as of %s", async (fy, asOf) => {
    const expected = await referenceDashboard(db, fy, asOf);
    const actual = await loadDashboard(db, fy, asOf);
    expect(actual.kpis).toEqual(expected.kpis);
    expect(actual.monthly).toEqual(expected.monthly);
    expect(actual.expensesByGroup).toEqual(expected.expensesByGroup);
  });

  it("matches with refunds, reversals and member-tagged lines in the ledger", async () => {
    const ids = (await d1.prepare("select id from journal_entries order by id limit 3").all())
      .results as Array<{ id: string }>;
    expect(ids.length).toBe(3);
    for (const { id } of ids) await reverseEntry(db, id, { date: "2026-12-10", actorId: null });
    const expected = await referenceDashboard(db, "2026-27", AS_OF);
    const actual = await loadDashboard(db, "2026-27", AS_OF);
    expect(actual.kpis).toEqual(expected.kpis);
    expect(actual.monthly).toEqual(expected.monthly);
    expect(actual.expensesByGroup).toEqual(expected.expensesByGroup);
  });

  it("stays far below the free-plan limit of 50 D1 queries", async () => {
    d1.resetQueryCount();
    await loadDashboard(db, "2026-27", AS_OF);
    expect(d1.queryCount).toBeLessThanOrEqual(15);
    d1.resetQueryCount();
    await loadContributions(db, { start: "2026-04-01", end: AS_OF });
    expect(d1.queryCount).toBeLessThanOrEqual(10);
  });

  it("reads a bounded number of ledger rows (months x accounts, not one per sale)", async () => {
    const full = await getLedgerLines(db, { end: AS_OF });
    const lean = await getMonthlyLedgerLines(db, { from: "2026-04-01", asOf: AS_OF });
    expect(full.length).toBeGreaterThan(300);
    expect(lean.length).toBeLessThan(full.length / 3);
    expect(lean.every((l) => l.date <= AS_OF)).toBe(true);
  });
});

describe("loadContributions", () => {
  it("member sub-ledger figures equal a direct sum over every ledger line", async () => {
    const range = { start: "2026-10-01", end: AS_OF };
    const result = await loadContributions(db, range, { includeInactive: true });
    const lines = await getLedgerLines(db, { end: range.end });
    const logs = (await d1.prepare("select member_id, date, minutes from work_logs").all())
      .results as Array<{ member_id: string; date: string; minutes: number }>;
    let checkedMoney = 0;
    for (const row of result) {
      const mine = lines.filter((l) => l.memberId === row.memberId);
      const capital = mine
        .filter((l) => l.accountCode === "3000" && inRange(l.date, range))
        .reduce((a, l) => a + l.credit - l.debit, 0);
      const paid = mine
        .filter((l) => l.accountCode === "2000" && inRange(l.date, range))
        .reduce((a, l) => a + l.credit, 0);
      const owed = mine
        .filter((l) => l.accountCode === "2000")
        .reduce((a, l) => a + l.credit - l.debit, 0);
      const minutes = logs
        .filter((w) => w.member_id === row.memberId && inRange(w.date, range))
        .reduce((a, w) => a + w.minutes, 0);
      expect(row.capitalIn).toBe(capital);
      expect(row.expensesPaidPersonally).toBe(paid);
      expect(row.reimbursableOutstanding).toBe(owed);
      expect(row.hours).toBe(Math.round((minutes / 60) * 100) / 100);
      checkedMoney += Math.abs(capital) + Math.abs(owed) + minutes;
    }
    expect(checkedMoney).toBeGreaterThan(0);
  });

  it("does not depend on how far back the range starts", async () => {
    const wide = await loadContributions(db, { start: "2026-01-01", end: AS_OF });
    const narrow = await loadContributions(db, { start: addDays(AS_OF, -1), end: AS_OF });
    for (const n of narrow) {
      const w = wide.find((r) => r.memberId === n.memberId)!;
      expect(n.reimbursableOutstanding).toBe(w.reimbursableOutstanding);
    }
  });
});

describe("SQL-aggregated KPI inputs equal the row-by-row computation", () => {
  const cases = [
    "2026-12-15",
    "2026-12-01",
    "2026-10-31",
    "2026-04-20",
    "2027-03-31",
    "2025-03-31",
  ];

  it.each(cases)(
    "loadRuleContext and loadKpis match an independent raw-row path (%s)",
    async (asOf) => {
      const accountRows = (await listAccounts(db, { includeInactive: true })).map(toAccountDef);
      const expected = computeKpis(await referenceInputs(asOf), accountRows);
      expect((await loadRuleContext(db, asOf)).kpis).toEqual(expected);
      expect((await loadRuleContext(db, asOf, { aggregate: true })).kpis).toEqual(expected);
      expect(await loadKpis(db, asOf)).toEqual(expected);
    },
  );

  it("subscription aggregates match core's definition on awkward rows", async () => {
    const insert = (
      id: string,
      status: string,
      started: string | null,
      cancelled: string | null,
      mrr: number,
    ) =>
      d1
        .prepare(
          "insert into subscriptions (id, razorpay_subscription_id, status, mrr_paise, started_at, cancelled_at) values (?, ?, ?, ?, ?, ?)",
        )
        .bind(id, `sub_edge_${id}`, status, mrr, started, cancelled)
        .run();
    // UTC timestamps either side of the IST midnight that starts the 30-day window (2026-11-17).
    await insert("e1", "active", "2026-11-16T18:29:59.999Z", null, 111);
    await insert("e2", "active", "2026-11-16T18:30:00.000Z", null, 222);
    await insert("e3", "cancelled", "2026-05-01", "2026-11-16T18:29:00.000Z", 333); // gone at baseline
    await insert("e4", "cancelled", "2026-05-01", "2026-11-16T18:31:00.000Z", 444); // churns in window
    await insert("e5", "cancelled", "2026-05-01", null, 555); // undated cancel
    await insert("e6", "paused", null, null, 666); // no started_at: falls back to created_at
    await insert("e7", "pending", "2026-12-01", null, 777); // never counted
    for (const asOf of [...cases, "2026-12-16", "2026-12-17"]) {
      const raw = (await referenceInputs(asOf)).subscriptions;
      expect(raw.some((r) => r.mrr === 777)).toBe(false);
      expect(await loadSubscriptionAggregates(db, asOf)).toEqual(aggregateSubscriptions(raw, asOf));
    }
    const aggregates = await loadSubscriptionAggregates(db, "2026-12-16");
    expect(aggregates.churned30).toBeGreaterThanOrEqual(1);
    expect(aggregates.new30).toBeGreaterThanOrEqual(1);
  });

  it("reads one row per content item and per member, in a few queries", async () => {
    d1.resetQueryCount();
    const inputs = await loadKpiInputs(db, AS_OF, { aggregate: true });
    expect(d1.queryCount).toBeLessThanOrEqual(5);
    const contentCount = Number(await d1.prepare("select count(*) as c from content").first("c"));
    const memberCount = Number(
      await d1.prepare("select count(distinct member_id) as c from work_logs").first("c"),
    );
    expect(inputs.contentMetrics.length).toBeLessThanOrEqual(contentCount);
    expect(inputs.workLogs.length).toBe(memberCount);
    expect(inputs.subscriptions).toEqual([]);
    // Same per-content sums as the raw rows.
    const raw = (await referenceInputs(AS_OF)).contentMetrics;
    for (const m of inputs.contentMetrics) {
      const mine = raw.filter((r) => r.contentId === m.contentId);
      expect(m.views).toBe(mine.reduce((a, r) => a + r.views, 0));
      expect(m.siteClicks).toBe(mine.reduce((a, r) => a + r.siteClicks, 0));
    }
  });
});

describe("attributeContentRevenue", () => {
  const pub = (id: string, productId: string, publishedAt: string) => ({
    id,
    productId,
    publishedAt,
  });

  /** The previous implementation: one equal split per sale-day (and per product). */
  function dayByDay(
    sales: Array<{ productId: string; date: string; amount: number }>,
    items: Array<{ id: string; productId: string; publishedAt: string }>,
  ): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of sales) {
      const eligible = items
        .filter((c) => c.productId === r.productId && c.publishedAt <= r.date)
        .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id));
      if (eligible.length === 0 || r.amount === 0) continue;
      const parts = allocate(
        r.amount,
        eligible.map(() => 1),
      );
      eligible.forEach((c, i) => out.set(c.id, (out.get(c.id) ?? 0) + parts[i]!));
    }
    return out;
  }
  const asMap = (rows: Array<{ contentId: string; amount: number }>) =>
    new Map(rows.map((r) => [r.contentId, r.amount]));

  it("shares each day's income among the items already published for the product", () => {
    const rows = attributeContentRevenue(
      [
        { productId: "p", date: "2026-11-30", amount: 5_000 }, // nothing published yet
        { productId: "p", date: "2026-12-05", amount: 1_000 },
        { productId: "p", date: "2026-12-12", amount: 600 },
        { productId: "q", date: "2026-12-12", amount: 9_999 }, // no content for q
      ],
      [pub("c2", "p", "2026-12-10"), pub("c1", "p", "2026-12-01"), pub("c3", "p", "2027-01-01")],
    );
    expect(asMap(rows)).toEqual(
      new Map([
        ["c1", 1_300],
        ["c2", 300],
      ]),
    );
  });

  it("handles refunds, zero days and a sale on the publish day", () => {
    const rows = attributeContentRevenue(
      [
        { productId: "p", date: "2026-12-01", amount: 1_000 }, // c1 published that day
        { productId: "p", date: "2026-12-02", amount: -400 }, // net refund day
        { productId: "p", date: "2026-12-03", amount: 0 },
      ],
      [pub("c1", "p", "2026-12-01")],
    );
    expect(rows).toEqual([{ contentId: "c1", amount: 600 }]);
  });

  it("equals the day-by-day split exactly when the amounts divide evenly", () => {
    const items = Array.from({ length: 5 }, (_, i) =>
      pub(`c${i}`, "p", `2026-0${i + 1}-${i % 2 ? "05" : "20"}`),
    );
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const sales = Array.from({ length: 150 }, (_, i) => ({
      productId: "p",
      date: addDays("2026-01-01", i * 2),
      amount: 60 * Math.floor(rand() * 500 - 20), // multiples of lcm(1..5): never a stray paisa
    }));
    expect(asMap(attributeContentRevenue(sales, items))).toEqual(dayByDay(sales, items));
  });

  it("keeps the total exact and each item within a paisa per sale-day otherwise", () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      pub(`c${i}`, "p", addDays("2026-01-01", i * 30)),
    );
    let seed = 99;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const sales = Array.from({ length: 200 }, (_, i) => ({
      productId: "p",
      date: addDays("2026-01-01", i),
      amount: Math.floor(rand() * 100_000 - 5_000),
    }));
    const expected = dayByDay(sales, items);
    const actual = asMap(attributeContentRevenue(sales, items));
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, v) => a + v, 0);
    expect(sum(actual)).toBe(sum(expected));
    for (const [id, amount] of expected) {
      expect(Math.abs((actual.get(id) ?? 0) - amount)).toBeLessThanOrEqual(sales.length);
    }
  });

  it("is linear: 1,000 items and 2,000 sale-days produce at most 1,000 rows", () => {
    const items = Array.from({ length: 1_000 }, (_, i) =>
      pub(`c${i}`, "p", addDays("2024-01-01", i)),
    );
    const sales = Array.from({ length: 2_000 }, (_, i) => ({
      productId: "p",
      date: addDays("2024-01-01", i),
      amount: 1_000 + i,
    }));
    const rows = attributeContentRevenue(sales, items);
    expect(rows.length).toBeLessThanOrEqual(1_000);
    expect(rows.reduce((a, r) => a + r.amount, 0)).toBe(sales.reduce((a, r) => a + r.amount, 0));
  });
});

describe("loadContributions revenueAttributed and task completion days", () => {
  const actor = { actorId: null };
  async function setup() {
    const a = (
      await createMember(
        db,
        { name: "Asha", email: "a@x.in", role: "partner", type: "partner" },
        { ...actor, allowPartialShares: true },
      )
    ).id;
    const b = (
      await createMember(
        db,
        { name: "Ravi", email: "b@x.in", role: "partner", type: "partner" },
        { ...actor, allowPartialShares: true },
      )
    ).id;
    const product = (await createProduct(db, { kind: "course", name: "Course" }, actor)).id;
    return { a, b, product };
  }
  const sale = (productId: string, date: string, rupees: string) =>
    postEntry(
      db,
      income({
        date,
        memo: `sale ${date}`,
        amount: parseRupees(rupees),
        amountIncludesGst: false,
        gstRegistered: false,
        revenueAccount: "4010",
        productId,
      }),
      actor,
    );
  const revenueOf = async (range: { start: string; end: string }) =>
    new Map(
      (await loadContributions(db, range, { includeInactive: true }))
        .filter((r) => r.name === "Asha" || r.name === "Ravi")
        .map((r) => [r.name, r.revenueAttributed]),
    );

  it("splits product income 70/30 between creator and editor, across publish dates", async () => {
    const { a, b, product } = await setup();
    await createContent(
      db,
      {
        kind: "premium",
        platform: "premium_site",
        title: "c1",
        productId: product,
        creatorId: a,
        editorId: b,
        publishedAt: "2026-12-01",
      },
      actor,
    );
    await createContent(
      db,
      {
        kind: "premium",
        platform: "premium_site",
        title: "c2",
        productId: product,
        creatorId: b,
        publishedAt: "2026-12-10",
      },
      actor,
    );
    await sale(product, "2026-11-20", "5000"); // before anything was published: unattributed
    await sale(product, "2026-12-05", "10000"); // c1 only
    await sale(product, "2026-12-12", "6000"); // c1 and c2: 3000 each
    await sale(product, "2027-01-05", "9999"); // outside the range
    const rev = await revenueOf({ start: "2026-12-01", end: "2026-12-31" });
    // c1: 10000 + 3000 = 13000 -> Asha 70% = 9100, Ravi 30% = 3900. c2: 3000 -> Ravi.
    expect(rev.get("Asha")).toBe(parseRupees("9100"));
    expect(rev.get("Ravi")).toBe(parseRupees("3900") + parseRupees("3000"));
    // Widening the range pulls in the January sale too (shared by c1 and c2).
    const wide = await revenueOf({ start: "2026-12-01", end: "2027-01-31" });
    const extra = parseRupees("9999");
    expect((wide.get("Asha") ?? 0) + (wide.get("Ravi") ?? 0)).toBe(parseRupees("16000") + extra);
  });

  it("untagged income and unpublished content earn nothing", async () => {
    const { a, product } = await setup();
    await createContent(
      db,
      {
        kind: "premium",
        platform: "premium_site",
        title: "draft",
        productId: product,
        creatorId: a,
      },
      actor,
    );
    await sale(product, "2026-12-05", "1000");
    const rev = await revenueOf({ start: "2026-12-01", end: "2026-12-31" });
    expect(rev.get("Asha")).toBe(0);
  });

  it("matches the day-by-day attribution on the demo seed (within a rupee per member)", async () => {
    const range = { start: "2026-04-01", end: AS_OF };
    const result = await loadContributions(db, range, { includeInactive: true });
    const sales = await rawRows<{ productId: string; date: string; amount: number }>(
      `select jl.product_id as productId, jl.date as date, sum(jl.credit_paise - jl.debit_paise) as amount
         from journal_lines jl join accounts a on a.id = jl.account_id
        where a.type = 'income' and jl.product_id is not null and jl.date >= ? and jl.date <= ?
        group by jl.product_id, jl.date`,
      range.start,
      range.end,
    );
    const items = await rawRows<{
      id: string;
      productId: string;
      publishedAt: string;
      creatorId: string | null;
      editorId: string | null;
    }>(
      "select id, product_id as productId, published_at as publishedAt, creator_id as creatorId, editor_id as editorId from content where published_at is not null and product_id is not null",
    );
    const perContent = new Map<string, number>();
    for (const r of sales) {
      const eligible = items
        .filter((c) => c.productId === r.productId && istDay(c.publishedAt) <= r.date)
        .sort((x, y) => x.publishedAt.localeCompare(y.publishedAt) || x.id.localeCompare(y.id));
      if (eligible.length === 0 || r.amount === 0) continue;
      const parts = allocate(
        Number(r.amount),
        eligible.map(() => 1),
      );
      eligible.forEach((c, i) => {
        // Split each day's share the way core does, row by row.
        const [cr, ed] =
          c.creatorId && c.editorId && c.creatorId !== c.editorId
            ? (allocate(parts[i]!, [
                DEFAULT_REVENUE_SPLIT.creatorBp,
                DEFAULT_REVENUE_SPLIT.editorBp,
              ]) as [number, number])
            : [parts[i]!, 0];
        const mine = (id: string | null, amt: number) =>
          id && perContent.set(id, (perContent.get(id) ?? 0) + amt);
        mine(c.creatorId ?? c.editorId, cr);
        if (c.creatorId && c.editorId && c.creatorId !== c.editorId) mine(c.editorId, ed);
      });
    }
    let attributed = 0;
    for (const row of result) {
      attributed += row.revenueAttributed;
      expect(
        Math.abs(row.revenueAttributed - (perContent.get(row.memberId) ?? 0)),
      ).toBeLessThanOrEqual(100);
    }
    expect(attributed).toBeGreaterThan(0);
  });

  it("counts a task on the IST day it was completed (18:30Z belongs to the next IST day)", async () => {
    const { a } = await setup();
    const doneAt = (id: string, completedAt: string) =>
      d1
        .prepare(
          "insert into tasks (id, title, assignee_id, status, impact, completed_at) values (?, ?, ?, 'done', 'revenue', ?)",
        )
        .bind(id, id, a, completedAt)
        .run();
    await doneAt("t-before", "2026-12-14T18:29:59.999Z"); // 2026-12-14 23:59:59 IST
    await doneAt("t-start", "2026-12-14T18:30:00.000Z"); // 2026-12-15 00:00:00 IST
    await doneAt("t-end", "2026-12-15T18:29:59.999Z"); // 2026-12-15 23:59:59 IST
    await doneAt("t-next", "2026-12-15T18:30:00.000Z"); // 2026-12-16 00:00:00 IST
    const done = async (start: string, end: string) =>
      (await loadContributions(db, { start, end }, { includeInactive: true })).find(
        (r) => r.memberId === a,
      )!.tasksDone.revenue;
    expect(await done("2026-12-15", "2026-12-15")).toBe(2); // t-start and t-end
    expect(await done("2026-12-14", "2026-12-14")).toBe(1); // t-before only
    expect(await done("2026-12-16", "2026-12-16")).toBe(1); // t-next only
    expect(await done("2026-12-14", "2026-12-16")).toBe(4);
  });
});
