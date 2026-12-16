import { KPI_DEFINITIONS } from "@aurelia/core";
import { describe, expect, it } from "vite-plus/test";
import {
  formatBp,
  formatDigest,
  formatKpis,
  formatKpiValue,
  formatPnl,
  formatTasks,
  renderTable,
} from "./format.ts";
import type { PnlReport } from "./types.ts";

describe("formatBp", () => {
  it.each([
    [1850, "18.5%"],
    [0, "0.0%"],
    [-1234, "-12.3%"],
    [10_000, "100.0%"],
    [5, "0.1%"],
  ])("%i bp -> %s", (bp, text) => {
    expect(formatBp(bp)).toBe(text);
  });
});

describe("formatKpiValue", () => {
  it("formats by unit", () => {
    expect(formatKpiValue("paise", 11_800_000)).toBe("₹1,18,000.00");
    expect(formatKpiValue("paise", -25_000)).toBe("-₹250.00");
    expect(formatKpiValue("bp", 2550)).toBe("25.5%");
    expect(formatKpiValue("months", 7.25)).toBe("7.3 months");
    expect(formatKpiValue("count", 1234567)).toBe("12,34,567");
    expect(formatKpiValue("ratio", 3.456)).toBe("3.46x");
  });
  it("renders null and missing as n/a", () => {
    for (const def of KPI_DEFINITIONS) {
      expect(formatKpiValue(def.unit, null)).toBe("n/a");
      expect(formatKpiValue(def.unit, undefined)).toBe("n/a");
    }
  });
});

describe("formatKpis", () => {
  it("prints label, value and description for every definition", () => {
    const kpis: Record<string, unknown> = Object.fromEntries(
      KPI_DEFINITIONS.map((d) => [d.id, null]),
    );
    kpis.revenueMtd = 500_000;
    kpis.runwayMonths = 12;
    kpis.costGrowthByGroupMoM = [
      { group: "Software", current: 20_000, previous: 10_000, growthBp: 10_000 },
    ];
    const text = formatKpis({ asOf: "2026-12-16", kpis });
    expect(text).toContain("KPIs as of 2026-12-16");
    expect(text).toContain("Revenue (this month): ₹5,000.00");
    expect(text).toContain("12.0 months");
    expect(text).toContain("Software");
    expect(text).toContain("100.0%");
    for (const def of KPI_DEFINITIONS) {
      expect(text).toContain(def.label);
      expect(text).toContain(def.description);
    }
  });
});

const REPORT: PnlReport = {
  fy: "2026-27",
  months: [
    { month: "2026-04", income: 11_800_000, expenses: 2_000_000, net: 9_800_000 },
    { month: "2026-05", income: 0, expenses: 150_000, net: -150_000 },
  ],
  totals: { income: 11_800_000, expenses: 2_150_000, net: 9_650_000, marginBp: 8178 },
  byAccount: [
    { code: "4000", name: "Subscriptions", type: "income", amount: 11_800_000 },
    { code: "5100", name: "Software", type: "expense", amount: 1_000_000 },
    { code: "5000", name: "Video production", type: "expense", amount: 900_000 },
    { code: "5110", name: "Hosting", type: "expense", amount: 100_000 },
    { code: "5200", name: "Ads", type: "expense", amount: 50_000 },
    { code: "5300", name: "Contractors", type: "expense", amount: 40_000 },
    { code: "5900", name: "Other expenses", type: "expense", amount: 30_000 },
    { code: "5600", name: "Bank charges", type: "expense", amount: 30_000 },
  ],
};

describe("formatPnl", () => {
  const text = formatPnl(REPORT);

  it("renders the monthly table with Indian formatting and totals", () => {
    expect(text).toContain("Profit & loss, FY 2026-27");
    expect(text).toMatch(/Month\s+Income\s+Expenses\s+Net/);
    expect(text).toMatch(/Apr 2026\s+₹1,18,000\.00\s+₹20,000\.00\s+₹98,000\.00/);
    expect(text).toMatch(/May 2026\s+₹0\.00\s+₹1,500\.00\s+-₹1,500\.00/);
    expect(text).toMatch(/Total\s+₹1,18,000\.00\s+₹21,500\.00\s+₹96,500\.00/);
  });

  it("shows the margin and only the top 5 expense accounts", () => {
    expect(text).toContain("Margin: 81.8%");
    const top = text.slice(text.indexOf("Top expense accounts"));
    expect(top).toContain("Software");
    expect(top).toContain("Contractors");
    expect(top).not.toContain("Subscriptions"); // income accounts excluded
    expect(top).not.toContain("Other expenses"); // 6th by amount
    expect(top).toMatch(/Software\s+₹10,000\.00\s+46\.5%/);
  });

  it("aligns columns", () => {
    const rows = text.split("\n").filter((l) => /^(Apr|May|Total|Month)/.test(l));
    expect(new Set(rows.map((r) => r.length)).size).toBe(1);
  });

  it("handles a null margin and no expenses", () => {
    const empty = formatPnl({
      fy: "2026-27",
      months: [],
      totals: { income: 0, expenses: 0, net: 0, marginBp: null },
      byAccount: [],
    });
    expect(empty).toContain("Margin: n/a");
    expect(empty).toContain("(none)");
  });
});

describe("renderTable / formatTasks", () => {
  it("pads to the widest cell and right-aligns numbers", () => {
    expect(
      renderTable(
        [
          ["A", "B"],
          ["xx", "1"],
          ["y", "22"],
        ],
        ["l", "r"],
      ),
    ).toBe(["A    B", "--  --", "xx   1", "y   22"].join("\n"));
  });
  it("formats tasks and the empty case", () => {
    expect(formatTasks([])).toBe("No tasks.");
    const text = formatTasks([
      {
        id: "t1",
        title: "Edit",
        status: "open",
        priority: 2,
        impact: "revenue",
        dueOn: "2026-12-20",
        assigneeId: null,
      },
    ]);
    expect(text).toMatch(/t1\s+Edit\s+open\s+2\s+revenue\s+2026-12-20\s+-/);
  });
});

describe("formatDigest with the real API payload", () => {
  it("renders { label, unit, value } KPIs and rupee amounts, never [object Object]", () => {
    const text = formatDigest({
      asOf: "2026-12-16",
      payload: {
        kpis: {
          revenueMtd: { label: "Revenue (this month)", unit: "rupees", value: 30084 },
          marginBpFytd: { label: "Profit margin (this FY)", unit: "percent", value: 19.19 },
          runwayMonths: { label: "Runway", unit: "months", value: null },
          activeSubs: { label: "Active subscribers", unit: "count", value: 24 },
        },
        monthly: [
          { month: "Dec 2026", incomeRupees: 30084, expensesRupees: 80572.68, growthPercent: 12.5 },
        ],
      },
    });
    expect(text).not.toContain("[object Object]");
    expect(text).toContain("Revenue (this month): ₹30,084.00");
    expect(text).toContain("Profit margin (this FY): 19.19%");
    expect(text).toContain("Runway: n/a");
    expect(text).toContain("Active subscribers: 24");
    expect(text).toContain("₹80,572.68");
    expect(text).toContain("12.5%");
  });
});
