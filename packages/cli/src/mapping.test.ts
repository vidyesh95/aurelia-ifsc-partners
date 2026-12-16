import { describe, expect, it } from "vite-plus/test";
import {
  buildExpenseBody,
  buildIdeaBody,
  buildIncomeBody,
  buildInsightBody,
  buildWorkLogBody,
  gstPercentToBp,
  normalizeAmount,
  resolveCategory,
  resolveMinutes,
} from "./mapping.ts";

const NOW = new Date("2026-12-16T20:00:00Z"); // already 2026-12-17 in IST

describe("resolveCategory", () => {
  it.each([
    ["production", "5000"],
    ["equipment", "5010"],
    ["software", "5100"],
    ["cloudflare", "5110"],
    ["hosting", "5110"],
    ["ads", "5200"],
    ["marketing", "5200"],
    ["contractors", "5300"],
    ["salaries", "5310"],
    ["fees", "5400"],
    ["compliance", "5500"],
    ["bank", "5600"],
    ["other", "5900"],
    ["Software", "5100"],
    ["5300", "5300"],
  ])("expense %s -> %s", (input, code) => {
    expect(resolveCategory("expense", input)).toBe(code);
  });

  it.each([
    ["subscriptions", "4000"],
    ["one-time", "4010"],
    ["live", "4020"],
    ["adsense", "4100"],
    ["sponsorship", "4110"],
    ["affiliate", "4120"],
    ["other", "4900"],
    ["4120", "4120"],
  ])("income %s -> %s", (input, code) => {
    expect(resolveCategory("income", input)).toBe(code);
  });

  it("rejects unknown aliases and accounts of the wrong type", () => {
    expect(() => resolveCategory("expense", "snacks")).toThrow(/Unknown expense category/);
    expect(() => resolveCategory("expense", "4000")).toThrow(/not an expense account/);
    expect(() => resolveCategory("income", "5100")).toThrow(/not an income account/);
    expect(() => resolveCategory("expense", "9999")).toThrow(/not a known account/);
    expect(() => resolveCategory("expense", undefined)).toThrow(/required/);
  });
});

describe("gstPercentToBp", () => {
  it.each([
    ["0", 0],
    ["5", 500],
    ["18", 1800],
    ["18.0", 1800],
    ["40", 4000],
    ["18%", 1800],
  ])("%s -> %i bp", (input, bp) => {
    expect(gstPercentToBp(input)).toBe(bp);
  });

  it.each(["12", "28", "4.5", "-18", "abc", "", "18.5"])("rejects %j", (input) => {
    expect(() => gstPercentToBp(input)).toThrow(/--gst/);
  });
});

describe("resolveMinutes", () => {
  it("converts hours to minutes", () => {
    expect(resolveMinutes("1.5", undefined)).toBe(90);
    expect(resolveMinutes("0.25", undefined)).toBe(15);
    expect(resolveMinutes("2", undefined)).toBe(120);
  });
  it("accepts whole minutes", () => {
    expect(resolveMinutes(undefined, "90")).toBe(90);
  });
  it("requires exactly one and positive values", () => {
    expect(() => resolveMinutes(undefined, undefined)).toThrow(/exactly one/);
    expect(() => resolveMinutes("1", "60")).toThrow(/exactly one/);
    expect(() => resolveMinutes("0", undefined)).toThrow(/less than one minute/);
    expect(() => resolveMinutes("-1", undefined)).toThrow(/--hours/);
    expect(() => resolveMinutes(undefined, "1.5")).toThrow(/--minutes/);
    expect(() => resolveMinutes(undefined, "0")).toThrow(/--minutes/);
  });
});

describe("normalizeAmount", () => {
  it("validates with parseRupees and returns a canonical string", () => {
    expect(normalizeAmount("11800")).toEqual({ paise: 1_180_000, rupees: "11800.00" });
    expect(normalizeAmount("₹1,18,000.5")).toEqual({ paise: 11_800_050, rupees: "118000.50" });
    expect(normalizeAmount("0.05").rupees).toBe("0.05");
  });
  it("rejects bad amounts", () => {
    expect(() => normalizeAmount("12.345")).toThrow(RangeError);
    expect(() => normalizeAmount("abc")).toThrow(RangeError);
    expect(() => normalizeAmount("0")).toThrow(/greater than zero/);
    expect(() => normalizeAmount("-5")).toThrow(/greater than zero/);
    expect(() => normalizeAmount(undefined)).toThrow(/required/);
  });
});

describe("buildExpenseBody", () => {
  it("maps flags to the API body", () => {
    expect(
      buildExpenseBody(
        {
          amount: "11800",
          category: "software",
          memo: " Figma ",
          gst: "18",
          paidBy: "a@b.co",
          date: "2026-12-01",
          inter: true,
          itc: false,
          ref: "inv-1",
        },
        NOW,
      ),
    ).toEqual({
      date: "2026-12-01",
      amountRupees: "11800.00",
      gstRateBp: 1800,
      amountIncludesGst: true,
      memo: "Figma",
      supply: "inter",
      externalRef: "inv-1",
      expenseAccount: "5100",
      paidBy: "a@b.co",
      claimInputCredit: false,
    });
  });

  it("uses sensible defaults: IST today, paid by business, no optional fields", () => {
    expect(
      buildExpenseBody({ amount: "100", category: "5900", memo: "x", itc: true }, NOW),
    ).toEqual({
      date: "2026-12-17",
      amountRupees: "100.00",
      memo: "x",
      expenseAccount: "5900",
      paidBy: "business",
    });
  });

  it("says the amount includes GST unless --excl (the API default is the opposite)", () => {
    const base = { amount: "11800", category: "software", memo: "x", gst: "18" };
    expect(buildExpenseBody(base, NOW)).toMatchObject({ gstRateBp: 1800, amountIncludesGst: true });
    expect(buildIncomeBody({ ...base, category: "other" }, NOW)).toMatchObject({
      amountIncludesGst: true,
    });
  });

  it("sends amountIncludesGst=false for --excl and requires --gst with it", () => {
    const body = buildExpenseBody(
      { amount: "100", category: "software", memo: "x", gst: "5", excl: true },
      NOW,
    );
    expect(body).toMatchObject({ gstRateBp: 500, amountIncludesGst: false });
    expect(() =>
      buildExpenseBody({ amount: "100", category: "software", memo: "x", excl: true }, NOW),
    ).toThrow(/--excl/);
  });

  it("validates date, memo and paid-by", () => {
    const base = { amount: "100", category: "software", memo: "x" };
    expect(() => buildExpenseBody({ ...base, date: "2026-02-30" }, NOW)).toThrow(/--date/);
    expect(() => buildExpenseBody({ ...base, memo: "  " }, NOW)).toThrow(/--memo/);
    expect(() => buildExpenseBody({ ...base, paidBy: "someone" }, NOW)).toThrow(/--paid-by/);
  });
});

describe("buildIncomeBody", () => {
  it("maps revenue account and product", () => {
    expect(
      buildIncomeBody(
        {
          amount: "999.5",
          category: "subscriptions",
          memo: "Plan",
          product: "p1",
          gst: "18",
          excl: true,
        },
        NOW,
      ),
    ).toEqual({
      date: "2026-12-17",
      amountRupees: "999.50",
      gstRateBp: 1800,
      amountIncludesGst: false,
      memo: "Plan",
      revenueAccount: "4000",
      productId: "p1",
    });
  });
});

describe("buildWorkLogBody", () => {
  it("builds the body from hours", () => {
    expect(
      buildWorkLogBody({ hours: "1.5", note: "Edit", task: "t1", url: "https://x.test/a" }, NOW),
    ).toEqual({
      date: "2026-12-17",
      minutes: 90,
      taskId: "t1",
      note: "Edit",
      deliverableUrl: "https://x.test/a",
    });
  });
  it("rejects a malformed url", () => {
    expect(() => buildWorkLogBody({ minutes: "30", note: "x", url: "nope" }, NOW)).toThrow(/--url/);
  });
});

describe("buildIdeaBody", () => {
  const valid = {
    title: " Raise price ",
    description: "Move Plan A up",
    category: "revenue",
    impact: "8",
    confidence: "6",
    ease: "10",
  };

  it("maps flags to the API body", () => {
    expect(buildIdeaBody({ ...valid, expectedMonthly: "25000", source: "AI" })).toEqual({
      title: "Raise price",
      description: "Move Plan A up",
      category: "revenue",
      impact: 8,
      confidence: 6,
      ease: 10,
      expectedMonthlyRupees: "25000.00",
      source: "ai",
    });
  });

  it("omits optional fields when absent", () => {
    const body = buildIdeaBody(valid);
    expect(body).not.toHaveProperty("expectedMonthlyRupees");
    expect(body).not.toHaveProperty("source");
  });

  it.each(["revenue", "cost", "product", "marketing", "ops"])("accepts category %s", (category) => {
    expect(buildIdeaBody({ ...valid, category }).category).toBe(category);
  });

  it.each(["0", "11", "-1", "5.5", "abc", "", "1e1"])("rejects score %j", (bad) => {
    for (const flag of ["impact", "confidence", "ease"] as const) {
      expect(() => buildIdeaBody({ ...valid, [flag]: bad })).toThrow(new RegExp(`--${flag}`));
    }
  });

  it("accepts the 1 and 10 boundaries", () => {
    expect(buildIdeaBody({ ...valid, impact: "1", ease: "10" })).toMatchObject({
      impact: 1,
      ease: 10,
    });
  });

  it("rejects bad category, source, text and rupee amounts", () => {
    expect(() => buildIdeaBody({ ...valid, category: "finance" })).toThrow(/--category/);
    expect(() => buildIdeaBody({ ...valid, category: undefined })).toThrow(/--category/);
    expect(() => buildIdeaBody({ ...valid, source: "bot" })).toThrow(/--source/);
    expect(() => buildIdeaBody({ ...valid, title: " " })).toThrow(/--title/);
    expect(() => buildIdeaBody({ ...valid, description: undefined })).toThrow(/--description/);
    expect(() => buildIdeaBody({ ...valid, expectedMonthly: "1.234" })).toThrow(RangeError);
    expect(() => buildIdeaBody({ ...valid, expectedMonthly: "0" })).toThrow(/--expected-monthly/);
  });
});

describe("buildInsightBody", () => {
  it("defaults severity to info", () => {
    expect(buildInsightBody({ title: "t", body: "b" })).toEqual({
      title: "t",
      body: "b",
      severity: "info",
    });
  });
  it.each(["info", "warn", "critical"])("accepts %s", (severity) => {
    expect(buildInsightBody({ title: "t", body: "b", severity }).severity).toBe(severity);
  });
  it("rejects bad severity and missing text", () => {
    expect(() => buildInsightBody({ title: "t", body: "b", severity: "high" })).toThrow(
      /--severity/,
    );
    expect(() => buildInsightBody({ title: "", body: "b" })).toThrow(/--title/);
    expect(() => buildInsightBody({ title: "t", body: " " })).toThrow(/--body/);
  });
});
