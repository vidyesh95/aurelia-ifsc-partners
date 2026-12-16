import { describe, expect, it } from "vite-plus/test";
import { ACCOUNT_CODES as A } from "./accounts.ts";
import {
  aggregateSubscriptions,
  computeKpis,
  KPI_DEFINITIONS,
  last30d,
  lastFullMonths,
  type KpiInputs,
} from "./kpis.ts";
import { exp, inc, kpiFixture, ledgerFrom, rs } from "./testing/fixtures.ts";

describe("computeKpis on the fixture", () => {
  const k = computeKpis(kpiFixture());

  it("computes period P&L figures", () => {
    expect(k.revenueMtd).toBe(rs("5000"));
    expect(k.expensesMtd).toBe(rs("2000"));
    expect(k.netMtd).toBe(rs("3000"));
    expect(k.revenueFytd).toBe(rs("65000"));
    expect(k.expensesFytd).toBe(rs("152000"));
    expect(k.netFytd).toBe(rs("-87000"));
    expect(k.marginBpFytd).toBe(-13_385);
  });

  it("computes cash, burn and runway", () => {
    expect(k.cash).toBe(rs("213000"));
    expect(k.avgMonthlyBurn3m).toBe(rs("30000"));
    expect(k.runwayMonths).toBe(7.1);
  });

  it("computes subscription metrics", () => {
    expect(k.activeSubs).toBe(4);
    expect(k.mrr).toBe(rs("10000"));
    expect(k.arpu).toBe(rs("2500"));
    expect(k.churnBp30d).toBe(2000); // s3 of 5 subscribers active 30 days ago
    expect(k.ltv).toBe(rs("12500"));
  });

  it("computes acquisition economics over the last 3 full months", () => {
    expect(k.cac).toBe(rs("40000")); // Rs 80,000 ads / 2 new subs (s2, s4)
    expect(k.ltvToCac).toBe(0.31);
    expect(k.ytToPaidConversionBp).toBe(50); // 1 new sub / 200 clicks
  });

  it("computes cost growth between the last two full months", () => {
    expect(k.costGrowthByGroupMoM).toEqual([
      { group: "Marketing", current: rs("30000"), previous: rs("30000"), growthBp: 0 },
      { group: "Production", current: rs("24000"), previous: rs("15000"), growthBp: 6000 },
      { group: "Software & hosting", current: rs("6000"), previous: rs("5000"), growthBp: 2000 },
    ]);
  });

  it("computes productivity metrics", () => {
    expect(k.revenuePerVideoFytd).toBe(2_166_667); // 65,000 / 3 videos
    expect(k.revenuePerHourFytd).toBe(433_333); // 65,000 / 15 hours
  });
});

describe("computeKpis edge cases", () => {
  const empty: KpiInputs = {
    lines: [],
    asOf: "2026-12-16",
    subscriptions: [],
    contentMetrics: [],
    content: [],
    workLogs: [],
  };

  it("returns null (not 0 or NaN) wherever a ratio is undefined", () => {
    const k = computeKpis(empty);
    expect(k).toMatchObject({
      revenueFytd: 0,
      cash: 0,
      avgMonthlyBurn3m: 0,
      activeSubs: 0,
      mrr: 0,
      marginBpFytd: null,
      runwayMonths: null,
      churnBp30d: null,
      arpu: null,
      cac: null,
      ltv: null,
      ltvToCac: null,
      ytToPaidConversionBp: null,
      revenuePerVideoFytd: null,
      revenuePerHourFytd: null,
      costGrowthByGroupMoM: [],
    });
  });

  it("has zero burn and no runway when profitable", () => {
    const k = computeKpis({
      ...empty,
      lines: ledgerFrom([
        inc("2026-10-05", 50000),
        exp("2026-10-06", 10000, A.EXP_SOFTWARE),
        inc("2026-11-05", 50000),
      ]),
    });
    expect(k.avgMonthlyBurn3m).toBe(0);
    expect(k.runwayMonths).toBeNull();
    expect(k.marginBpFytd).toBe(9000);
  });

  it("reports zero runway when cash is gone", () => {
    const k = computeKpis({
      ...empty,
      lines: ledgerFrom([exp("2026-10-06", 30000, A.EXP_SOFTWARE)]),
    });
    expect(k.avgMonthlyBurn3m).toBe(rs("10000"));
    expect(k.cash).toBe(rs("-30000"));
    expect(k.runwayMonths).toBe(0);
  });

  it("gives null LTV when nobody churned and null CAC with no new subscribers", () => {
    const k = computeKpis({
      ...empty,
      lines: ledgerFrom([exp("2026-10-06", 10000, A.EXP_ADS_MARKETING)]),
      subscriptions: [{ id: "a", status: "active", mrr: rs("1000"), startedAt: "2026-01-01" }],
    });
    expect(k.churnBp30d).toBe(0);
    expect(k.arpu).toBe(rs("1000"));
    expect(k.ltv).toBeNull();
    expect(k.cac).toBeNull();
    expect(k.ltvToCac).toBeNull();
  });

  it("returns null growth when the previous month had no spend", () => {
    const k = computeKpis({
      ...empty,
      lines: ledgerFrom([exp("2026-11-06", 10000, A.EXP_SOFTWARE)]),
    });
    expect(k.costGrowthByGroupMoM).toEqual([
      { group: "Software & hosting", current: rs("10000"), previous: 0, growthBp: null },
    ]);
  });

  it("ignores data after asOf", () => {
    const k = computeKpis({ ...empty, lines: ledgerFrom([inc("2026-12-17", 999)]) });
    expect(k.revenueMtd).toBe(0);
  });
});

describe("window helpers", () => {
  it("defines the last 30 days and full months", () => {
    expect(last30d("2026-12-16")).toEqual({ start: "2026-11-17", end: "2026-12-16" });
    expect(lastFullMonths("2026-01-05", 3)).toEqual(["2025-10", "2025-11", "2025-12"]);
  });
});

describe("KPI_DEFINITIONS", () => {
  it("documents every KPI exactly once", () => {
    const keys = Object.keys(computeKpis(kpiFixture())).sort();
    expect(KPI_DEFINITIONS.map((d) => d.id).sort()).toEqual(keys);
    for (const d of KPI_DEFINITIONS) {
      expect(["paise", "bp", "months", "count", "ratio"]).toContain(d.unit);
      expect(d.label.length).toBeGreaterThan(0);
      expect(d.description.length).toBeGreaterThan(10);
    }
  });
});

describe("aggregated subscription input", () => {
  const asOf = "2026-12-16";
  const sub = (
    id: string,
    status: "active" | "cancelled" | "paused",
    startedAt: string,
    cancelledAt: string | null,
    mrr = 100_000,
  ) => ({ id, status, mrr, startedAt, cancelledAt });
  const subs = [
    sub("a", "active", "2026-01-10", null),
    sub("b", "active", "2026-11-20", null, 250_000), // started inside the 30-day window
    sub("c", "cancelled", "2026-05-01", "2026-12-01"), // churned inside the window
    sub("d", "cancelled", "2026-05-01", "2026-10-01"), // gone before the window
    sub("e", "cancelled", "2026-05-01", null), // cancelled but undated: treated as gone
    sub("f", "paused", "2026-09-15", null), // live, not active
    sub("g", "active", "2026-10-31", null), // last full months boundary
    sub("h", "active", "2026-11-16", null, 7), // first day of the window
    sub("i", "active", "2026-12-16", null), // asOf itself
    sub("j", "cancelled", "2026-06-01", "2026-11-15"), // cancelled the day before window start
  ];

  it("aggregateSubscriptions summarises what computeKpis reads", () => {
    expect(aggregateSubscriptions(subs, asOf)).toEqual({
      activeCount: 5,
      activeMrr: 100_000 + 250_000 + 100_000 + 7 + 100_000,
      atRisk: 5, // a, c, f, g, h were live the day before the window
      churned30: 1,
      newLast3m: 4,
      new30: 2, // b and i (h started the day before the window)
    });
  });

  it.each([asOf, "2026-01-31", "2026-11-16", "2027-03-31", "2025-12-31"])(
    "computeKpis gives identical KPIs from rows and from aggregates (asOf %s)",
    (day) => {
      const base = { ...kpiFixture(), asOf: day, subscriptions: subs };
      const viaRows = computeKpis(base);
      const viaAggregates = computeKpis({
        ...base,
        subscriptions: [],
        subscriptionAggregates: aggregateSubscriptions(subs, day),
      });
      expect(viaAggregates).toEqual(viaRows);
    },
  );

  it("handles no subscriptions", () => {
    expect(aggregateSubscriptions([], asOf)).toEqual({
      activeCount: 0,
      activeMrr: 0,
      atRisk: 0,
      churned30: 0,
      newLast3m: 0,
      new30: 0,
    });
  });
});
