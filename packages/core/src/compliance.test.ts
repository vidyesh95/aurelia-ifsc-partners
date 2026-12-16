import { describe, expect, it } from "vite-plus/test";
import { upcomingObligations } from "./compliance.ts";

const monthly = { gstRegistered: true, gstFiling: "monthly" as const };
const ids = (items: ReturnType<typeof upcomingObligations>): string[] => items.map((i) => i.id);

describe("upcomingObligations", () => {
  it("lists monthly GST and TDS dates within the horizon, soonest first", () => {
    const items = upcomingObligations("2026-12-16", monthly);
    expect(items.map((i) => [i.id, i.dueDate, i.category, i.daysUntil])).toEqual([
      ["gstr3b:2026-11", "2026-12-20", "gst", 4],
      ["tds:2026-12", "2027-01-07", "tds", 22],
      ["gstr1:2026-12", "2027-01-11", "gst", 26],
      ["gstr3b:2026-12", "2027-01-20", "gst", 35],
    ]);
    expect(items[0]?.title).toMatch(/GSTR-3B.*Nov 2026/);
  });
  it("due date for March TDS is 30 April; other months stay on the 7th", () => {
    const march = upcomingObligations("2027-04-01", monthly, 45).find(
      (i) => i.id === "tds:2027-03",
    );
    expect(march).toMatchObject({ dueDate: "2027-04-30", category: "tds", daysUntil: 29 });
    // Not due on 7 April any more.
    expect(upcomingObligations("2027-04-07", monthly, 0).some((i) => i.id === "tds:2027-03")).toBe(
      false,
    );
    expect(upcomingObligations("2027-04-30", monthly, 0).map((i) => i.id)).toContain("tds:2027-03");
    // February deductions are still due on 7 March, April's on 7 May.
    expect(
      upcomingObligations("2027-03-01", monthly, 10).find((i) => i.id === "tds:2027-02")?.dueDate,
    ).toBe("2027-03-07");
    expect(
      upcomingObligations("2027-05-01", monthly, 10).find((i) => i.id === "tds:2027-04")?.dueDate,
    ).toBe("2027-05-07");
  });
  it("omits GST items when not registered", () => {
    expect(
      ids(upcomingObligations("2026-12-16", { gstRegistered: false, gstFiling: "monthly" })),
    ).toEqual(["tds:2026-12"]);
  });
  it("uses quarterly dates and PMT-06 for QRMP filers", () => {
    const items = upcomingObligations("2026-12-16", { gstRegistered: true, gstFiling: "qrmp" });
    expect(items.map((i) => [i.id, i.dueDate])).toEqual([
      ["pmt06:2026-11", "2026-12-25"],
      ["tds:2026-12", "2027-01-07"],
      ["gstr1:2026-12", "2027-01-13"],
      ["gstr3b:2026-12", "2027-01-22"],
    ]);
  });
  it("includes advance tax on 15 Jun / Sep / Dec / Mar", () => {
    expect(
      upcomingObligations("2026-09-01", monthly, 30).find((i) => i.category === "income_tax"),
    ).toMatchObject({
      id: "advance_tax:2026-27:2",
      dueDate: "2026-09-15",
    });
    expect(
      upcomingObligations("2026-12-10", monthly, 10).find((i) => i.id.startsWith("advance_tax"))
        ?.dueDate,
    ).toBe("2026-12-15");
    expect(
      upcomingObligations("2027-02-20", monthly, 30).find((i) => i.id.startsWith("advance_tax")),
    ).toMatchObject({
      id: "advance_tax:2026-27:4",
      dueDate: "2027-03-15",
    });
    expect(
      upcomingObligations("2026-05-20", monthly, 30).find((i) => i.id.startsWith("advance_tax"))
        ?.dueDate,
    ).toBe("2026-06-15");
  });
  it("treats the horizon and today as inclusive and skips overdue items", () => {
    expect(ids(upcomingObligations("2026-12-20", monthly, 0))).toEqual(["gstr3b:2026-11"]);
    expect(ids(upcomingObligations("2026-12-21", monthly, 0))).toEqual([]);
    expect(ids(upcomingObligations("2026-12-16", monthly, 4))).toEqual(["gstr3b:2026-11"]);
    expect(ids(upcomingObligations("2026-12-16", monthly, 3))).toEqual([]);
  });
  it("crosses the financial-year boundary", () => {
    const items = upcomingObligations("2027-03-20", monthly, 30);
    // March TDS is due on 30 April, outside this 30-day horizon.
    expect(ids(items)).toEqual(["gstr3b:2027-02", "gstr1:2027-03"]);
    expect(ids(upcomingObligations("2027-03-20", monthly, 45))).toContain("tds:2027-03");
  });
  it("defaults to a 45 day horizon and is stable between calls", () => {
    expect(upcomingObligations("2026-12-16", monthly)).toEqual(
      upcomingObligations("2026-12-16", monthly, 45),
    );
  });
});
