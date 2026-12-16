import { describe, expect, it } from "vite-plus/test";
import { ACCOUNT_CODES as A } from "../accounts.ts";
import { upcomingObligations } from "../compliance.ts";
import { computeKpis, type KpiInputs, type Kpis } from "../kpis.ts";
import { razorpayPayment, razorpaySettlement } from "../ledger.ts";
import { exp, inc, kpiFixture, ledgerFrom } from "../testing/fixtures.ts";
import {
  complianceDueSoonRule,
  costSpikeRule,
  highChurnRule,
  hoursConcentrationRule,
  INSIGHT_RULES,
  lowClickVideoRule,
  lowLtvToCacRule,
  netLossStreakRule,
  noRevenueRule,
  productLossRule,
  razorpayUnsettledRule,
  runRules,
  runwayRule,
  saasCreepRule,
  type RuleContext,
} from "./rules.ts";

function ctxFrom(inputs: KpiInputs, over: Partial<RuleContext> = {}): RuleContext {
  return {
    kpis: computeKpis(inputs),
    inputs,
    obligations: upcomingObligations(inputs.asOf, { gstRegistered: true, gstFiling: "monthly" }),
    memberHours: [],
    products: [{ id: "p1", name: "IFSC Masterclass" }],
    ...over,
  };
}
const withKpis = (patch: Partial<Kpis>): RuleContext => {
  const base = ctxFrom(kpiFixture());
  return { ...base, kpis: { ...base.kpis, ...patch } };
};
const bare = (entries: Parameters<typeof ledgerFrom>[0], asOf = "2026-12-16"): KpiInputs => ({
  lines: ledgerFrom(entries),
  asOf,
  subscriptions: [],
  contentMetrics: [],
  content: [],
  workLogs: [],
});

describe("rule set", () => {
  it("has twelve rules with unique ids", () => {
    expect(INSIGHT_RULES).toHaveLength(12);
    expect(new Set(INSIGHT_RULES.map((r) => r.id)).size).toBe(12);
  });
});

describe("runway_low", () => {
  it("warns under 6 months and goes critical under 3", () => {
    const warn = runwayRule.evaluate(withKpis({ runwayMonths: 5 }));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatchObject({
      ruleId: "runway_low",
      severity: "warn",
      dedupeKey: "runway_low:2026-12:warn",
    });
    expect(runwayRule.evaluate(withKpis({ runwayMonths: 2.9 }))[0]?.severity).toBe("critical");
    expect(runwayRule.evaluate(withKpis({ runwayMonths: 2.9 }))[0]?.dedupeKey).toBe(
      "runway_low:2026-12:critical",
    );
  });
  it("fires from real data when cash is short", () => {
    const out = runwayRule.evaluate(ctxFrom(kpiFixture({ capital: 150000 })));
    expect(out[0]?.severity).toBe("critical");
    expect(out[0]?.metrics.runwayMonths).toBe(2.1);
  });
  it("stays quiet with enough runway or no burn", () => {
    expect(runwayRule.evaluate(withKpis({ runwayMonths: 6 }))).toEqual([]);
    expect(runwayRule.evaluate(ctxFrom(kpiFixture()))).toEqual([]);
    expect(runwayRule.evaluate(withKpis({ runwayMonths: null }))).toEqual([]);
  });
});

describe("net_loss_streak", () => {
  it("fires after two loss-making full months", () => {
    const out = netLossStreakRule.evaluate(ctxFrom(kpiFixture()));
    expect(out).toHaveLength(1);
    expect(out[0]?.dedupeKey).toBe("net_loss_streak:2026-12");
    expect(out[0]?.metrics).toEqual({ lossPrevPrev: 3_000_000, lossPrev: 3_000_000 });
  });
  it("does not fire when the latest month was profitable", () => {
    expect(
      netLossStreakRule.evaluate(ctxFrom(kpiFixture({ extraEntries: [inc("2026-11-15", 50000)] }))),
    ).toEqual([]);
  });
});

describe("cost_spike", () => {
  it("fires for a group up more than 25% and at least Rs 5,000", () => {
    const out = costSpikeRule.evaluate(ctxFrom(kpiFixture()));
    expect(out).toHaveLength(1);
    expect(out[0]?.title).toMatch(/Production.*60%/);
    expect(out[0]?.dedupeKey).toBe("cost_spike:2026-11:Production");
    expect(out[0]?.metrics.increase).toBe(900_000);
  });
  it("ignores small absolute increases and growth of exactly 25%", () => {
    const small = bare([
      exp("2026-10-05", 1000, A.EXP_VIDEO_PRODUCTION),
      exp("2026-11-05", 2500, A.EXP_VIDEO_PRODUCTION),
    ]);
    expect(costSpikeRule.evaluate(ctxFrom(small))).toEqual([]);
    const exact = bare([
      exp("2026-10-05", 20000, A.EXP_ADS_MARKETING),
      exp("2026-11-05", 25000, A.EXP_ADS_MARKETING),
    ]);
    expect(costSpikeRule.evaluate(ctxFrom(exact))).toEqual([]);
    const big = bare([
      exp("2026-10-05", 20000, A.EXP_ADS_MARKETING),
      exp("2026-11-05", 26000, A.EXP_ADS_MARKETING),
    ]);
    expect(costSpikeRule.evaluate(ctxFrom(big))).toHaveLength(1);
  });
});

describe("high_churn", () => {
  it("fires above 8%", () => {
    const out = highChurnRule.evaluate(ctxFrom(kpiFixture()));
    expect(out).toHaveLength(1);
    expect(out[0]?.title).toMatch(/20%/);
    expect(highChurnRule.evaluate(withKpis({ churnBp30d: 801 }))).toHaveLength(1);
  });
  it("does not fire at 8% or when churn is unknown", () => {
    expect(highChurnRule.evaluate(withKpis({ churnBp30d: 800 }))).toEqual([]);
    expect(highChurnRule.evaluate(withKpis({ churnBp30d: null }))).toEqual([]);
  });
});

describe("ltv_to_cac_low", () => {
  it("fires below 3", () => {
    expect(lowLtvToCacRule.evaluate(ctxFrom(kpiFixture()))[0]?.metrics.ltvToCac).toBe(0.31);
    expect(lowLtvToCacRule.evaluate(withKpis({ ltvToCac: 2.99 }))).toHaveLength(1);
  });
  it("does not fire at 3 or above, or when unknown", () => {
    expect(lowLtvToCacRule.evaluate(withKpis({ ltvToCac: 3 }))).toEqual([]);
    expect(lowLtvToCacRule.evaluate(withKpis({ ltvToCac: null }))).toEqual([]);
  });
});

describe("product_loss", () => {
  it("fires for a product with income whose costs exceed it this FY", () => {
    const inputs = bare([
      inc("2026-10-05", 10000, A.REV_COURSES, "p1"),
      exp("2026-10-06", 15000, A.EXP_VIDEO_PRODUCTION, "p1"),
    ]);
    const out = productLossRule.evaluate(ctxFrom(inputs));
    expect(out).toHaveLength(1);
    expect(out[0]?.title).toBe("IFSC Masterclass is losing money this year");
    expect(out[0]?.dedupeKey).toBe("product_loss:2026-27:p1");
    expect(out[0]?.metrics).toMatchObject({
      income: 1_000_000,
      expenses: 1_500_000,
      net: -500_000,
      marginBp: -5000,
    });
  });
  it("does not fire for profitable, untagged or income-less products", () => {
    const profitable = bare([
      inc("2026-10-05", 10000, A.REV_COURSES, "p1"),
      exp("2026-10-06", 2000, A.EXP_VIDEO_PRODUCTION, "p1"),
    ]);
    expect(productLossRule.evaluate(ctxFrom(profitable))).toEqual([]);
    const noIncome = bare([exp("2026-10-06", 2000, A.EXP_VIDEO_PRODUCTION, "p1")]);
    expect(productLossRule.evaluate(ctxFrom(noIncome))).toEqual([]);
    const untagged = bare([
      inc("2026-10-05", 100, A.REV_COURSES),
      exp("2026-10-06", 2000, A.EXP_VIDEO_PRODUCTION),
    ]);
    expect(productLossRule.evaluate(ctxFrom(untagged))).toEqual([]);
  });
});

describe("saas_creep", () => {
  it("fires when SaaS grows and revenue is flat", () => {
    const inputs = bare([
      inc("2026-10-05", 20000),
      exp("2026-10-06", 5000, A.EXP_SOFTWARE),
      inc("2026-11-05", 20000),
      exp("2026-11-06", 8000, A.EXP_SOFTWARE),
    ]);
    const out = saasCreepRule.evaluate(ctxFrom(inputs));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ severity: "info", dedupeKey: "saas_creep:2026-11" });
  });
  it("does not fire when revenue grows or the SaaS increase is small", () => {
    expect(saasCreepRule.evaluate(ctxFrom(kpiFixture()))).toEqual([]); // revenue +50%
    const small = bare([
      inc("2026-10-05", 20000),
      exp("2026-10-06", 5000, A.EXP_SOFTWARE),
      inc("2026-11-05", 20000),
      exp("2026-11-06", 5500, A.EXP_SOFTWARE),
    ]);
    expect(saasCreepRule.evaluate(ctxFrom(small))).toEqual([]);
  });
});

describe("low_click_video", () => {
  const content: KpiInputs["content"] = ["v1", "v2", "v3", "v4", "v5"].map((id) => ({
    id,
    kind: "free",
    publishedAt: "2026-11-01",
  }));
  const metrics = (v1Clicks: number, scale = 1) => [
    { contentId: "v1", date: "2026-12-10", views: 10_000 * scale, siteClicks: v1Clicks },
    { contentId: "v2", date: "2026-12-10", views: 8_000 * scale, siteClicks: 400 },
    { contentId: "v3", date: "2026-12-10", views: 500 * scale, siteClicks: 0 },
    { contentId: "v4", date: "2026-12-10", views: 400 * scale, siteClicks: 0 },
    { contentId: "v5", date: "2026-12-10", views: 300 * scale, siteClicks: 0 },
  ];
  const run = (m: ReturnType<typeof metrics>, c = content) =>
    lowClickVideoRule.evaluate(ctxFrom({ ...kpiFixture(), content: c, contentMetrics: m }));

  it("fires for a top-quartile free video with under 1% click rate", () => {
    const out = run(metrics(20));
    expect(out).toHaveLength(1);
    expect(out[0]?.dedupeKey).toBe("low_click_video:2026-12:v1");
    expect(out[0]?.metrics).toMatchObject({ views: 10_000, siteClicks: 20, clickRateBp: 20 });
  });
  it("is skipped entirely when there is no click data in the window", () => {
    // Every video would read as a 0% click rate; with no tracked clicks that says nothing.
    const noClicks = metrics(0).map((m) => ({ ...m, siteClicks: 0 }));
    expect(run(noClicks)).toEqual([]);
    // One click anywhere means clicks are tracked again, so the rule applies.
    expect(run(metrics(0).map((m, i) => ({ ...m, siteClicks: i === 4 ? 1 : 0 })))).toHaveLength(2);
    // Clicks outside the 30-day window do not count as click data.
    expect(
      run([...noClicks, { contentId: "v1", date: "2026-10-01", views: 1, siteClicks: 50 }]),
    ).toEqual([]);
  });
  it("does not fire when the click rate is healthy", () => {
    expect(run(metrics(200))).toEqual([]);
  });
  it("ignores low-traffic videos, small catalogues, premium content and old metrics", () => {
    expect(run(metrics(0, 0.05))).toEqual([]); // top video only 500 views
    expect(run(metrics(20), content.slice(0, 3))).toEqual([]);
    expect(
      run(
        metrics(20),
        content.map((c) => ({ ...c, kind: "premium" as const })),
      ),
    ).toEqual([]);
    expect(run(metrics(20).map((m) => ({ ...m, date: "2026-10-01" })))).toEqual([]);
  });
});

describe("hours_concentration", () => {
  const run = (memberHours: Array<{ memberId: string; hours: number }>) =>
    hoursConcentrationRule.evaluate({ ...ctxFrom(kpiFixture()), memberHours });
  it("fires when one member logs more than 60%", () => {
    const out = run([
      { memberId: "m1", hours: 70 },
      { memberId: "m2", hours: 30 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.metrics.topShareBp).toBe(7000);
  });
  it("does not fire at 60%, with an even split, a solo logger or no hours", () => {
    expect(
      run([
        { memberId: "m1", hours: 60 },
        { memberId: "m2", hours: 40 },
      ]),
    ).toEqual([]);
    expect(
      run([
        { memberId: "m1", hours: 50 },
        { memberId: "m2", hours: 50 },
      ]),
    ).toEqual([]);
    expect(run([{ memberId: "m1", hours: 50 }])).toEqual([]);
    expect(
      run([
        { memberId: "m1", hours: 0 },
        { memberId: "m2", hours: 0 },
      ]),
    ).toEqual([]);
  });
});

describe("compliance_due_soon", () => {
  it("fires for GST / TDS items due within 5 days", () => {
    const out = complianceDueSoonRule.evaluate(ctxFrom(kpiFixture()));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      severity: "warn",
      dedupeKey: "compliance_due_soon:gstr3b:2026-11",
    });
    expect(out[0]?.title).toMatch(/due in 4 days/);
  });
  it("is critical within 2 days", () => {
    const out = complianceDueSoonRule.evaluate(ctxFrom(kpiFixture({ asOf: "2026-12-18" })));
    expect(out[0]?.severity).toBe("critical");
  });
  it("ignores items further out and income tax dates", () => {
    expect(complianceDueSoonRule.evaluate(ctxFrom(kpiFixture({ asOf: "2026-12-13" })))).toEqual([]); // 3B in 7 days, advance tax in 2 days
    expect(complianceDueSoonRule.evaluate({ ...ctxFrom(kpiFixture()), obligations: [] })).toEqual(
      [],
    );
  });
});

describe("no_revenue_14d", () => {
  it("fires after 14 days without revenue", () => {
    const out = noRevenueRule.evaluate(ctxFrom(kpiFixture({ asOf: "2026-12-30" })));
    expect(out).toHaveLength(1);
    expect(out[0]?.dedupeKey).toBe("no_revenue_14d:2026-12");
    expect(noRevenueRule.evaluate(ctxFrom(kpiFixture({ asOf: "2026-12-19" })))).toHaveLength(1);
  });
  it("does not fire with recent revenue (window includes day 14) or an empty ledger", () => {
    expect(noRevenueRule.evaluate(ctxFrom(kpiFixture()))).toEqual([]);
    expect(noRevenueRule.evaluate(ctxFrom(kpiFixture({ asOf: "2026-12-18" })))).toEqual([]);
    expect(noRevenueRule.evaluate(ctxFrom(bare([])))).toEqual([]);
  });
});

describe("razorpay_unsettled", () => {
  const pay = (date: string, id = "p1") =>
    razorpayPayment({
      date,
      paymentId: id,
      gross: 118_000,
      fee: 2_360,
      feeTax: 425,
      gstRateBp: 1800,
      supply: "inter",
      revenueAccount: A.REV_COURSES,
    });
  const settle = (date: string, amount: number, id = "s1") =>
    razorpaySettlement({ date, settlementId: id, amount });
  const run = (entries: Parameters<typeof ledgerFrom>[0]) => {
    const base = kpiFixture();
    return razorpayUnsettledRule.evaluate(
      ctxFrom({ ...base, lines: [...base.lines, ...ledgerFrom(entries)] }),
    );
  };

  it("fires when a payment is older than 7 days and unsettled", () => {
    const out = run([pay("2026-12-01")]);
    expect(out).toHaveLength(1);
    expect(out[0]?.metrics.unsettled).toBe(115_215);
    expect(out[0]?.dedupeKey).toBe("razorpay_unsettled:2026-12");
  });
  it("only counts what is still unsettled after partial payouts", () => {
    expect(run([pay("2026-12-01"), settle("2026-12-10", 50_000)])[0]?.metrics.unsettled).toBe(
      65_215,
    );
  });
  it("is quiet when settled, recent, or when a later payout covers the old payment", () => {
    expect(run([pay("2026-12-01"), settle("2026-12-05", 115_215)])).toEqual([]);
    expect(run([pay("2026-12-12")])).toEqual([]);
    expect(
      run([pay("2026-12-01"), pay("2026-12-14", "p2"), settle("2026-12-15", 115_215)]),
    ).toEqual([]);
    expect(run([])).toEqual([]);
  });
  it("treats exactly 7 days as not yet overdue", () => {
    expect(run([pay("2026-12-09")])).toEqual([]);
    expect(run([pay("2026-12-08")])).toHaveLength(1);
  });
});

describe("runRules", () => {
  it("returns drafts sorted by severity with unique, stable dedupe keys", () => {
    const ctx = ctxFrom(kpiFixture({ capital: 150000 }));
    const out = runRules(ctx);
    expect(out[0]?.ruleId).toBe("runway_low");
    expect(out[0]?.severity).toBe("critical");
    const order = { critical: 0, warn: 1, info: 2 } as const;
    expect(out.map((d) => order[d.severity])).toEqual(out.map((d) => order[d.severity]).sort());
    const keys = out.map((d) => d.dedupeKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(runRules(ctx).map((d) => d.dedupeKey)).toEqual(keys);
    for (const d of out) {
      expect(d.title.length).toBeGreaterThan(10);
      expect(d.body.length).toBeGreaterThan(40);
      expect(d.dedupeKey.startsWith(d.ruleId)).toBe(true);
    }
  });
  it("returns nothing for a healthy business", () => {
    const healthy = bare([inc("2026-12-10", 50000), exp("2026-12-11", 1000, A.EXP_SOFTWARE)]);
    const ctx = ctxFrom(healthy, { obligations: [] });
    expect(runRules(ctx)).toEqual([]);
  });
});
