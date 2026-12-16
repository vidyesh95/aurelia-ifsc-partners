import { describe, expect, it } from "vite-plus/test";
import {
  addDays,
  addFy,
  addMonths,
  daysBetween,
  fyMonths,
  fyOf,
  fyRange,
  inRange,
  isValidDate,
  monthKey,
  monthLabel,
  monthRange,
  monthsBetween,
  quarterOf,
  todayIST,
} from "./fy.ts";

describe("financial year", () => {
  it("rolls over on 1 April", () => {
    expect(fyOf("2027-03-31")).toBe("2026-27");
    expect(fyOf("2027-04-01")).toBe("2027-28");
    expect(fyOf("2026-04-01")).toBe("2026-27");
    expect(fyOf("2026-01-15")).toBe("2025-26");
    expect(fyOf("2099-12-31")).toBe("2099-00");
  });
  it("returns the range and months", () => {
    expect(fyRange("2026-27")).toEqual({ start: "2026-04-01", end: "2027-03-31" });
    expect(fyRange("1999-00")).toEqual({ start: "1999-04-01", end: "2000-03-31" });
    const months = fyMonths("2026-27");
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2026-04");
    expect(months[8]).toBe("2026-12");
    expect(months[9]).toBe("2027-01");
    expect(months[11]).toBe("2027-03");
  });
  it("validates labels", () => {
    expect(() => fyRange("2026-28")).toThrow();
    expect(() => fyRange("2026")).toThrow();
    expect(addFy("2026-27", 1)).toBe("2027-28");
  });
  it("computes quarters", () => {
    expect(quarterOf("2026-04-01")).toEqual({ fy: "2026-27", q: 1 });
    expect(quarterOf("2026-06-30")).toEqual({ fy: "2026-27", q: 1 });
    expect(quarterOf("2026-07-01")).toEqual({ fy: "2026-27", q: 2 });
    expect(quarterOf("2026-12-31")).toEqual({ fy: "2026-27", q: 3 });
    expect(quarterOf("2027-01-01")).toEqual({ fy: "2026-27", q: 4 });
    expect(quarterOf("2027-03-31")).toEqual({ fy: "2026-27", q: 4 });
    expect(quarterOf("2027-04-01")).toEqual({ fy: "2027-28", q: 1 });
  });
});

describe("months and dates", () => {
  it("handles month keys and ranges", () => {
    expect(monthKey("2026-12-16")).toBe("2026-12");
    expect(monthRange("2026-02")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(monthRange("2028-02").end).toBe("2028-02-29");
    expect(monthRange("2026-12").end).toBe("2026-12-31");
    expect(() => monthRange("2026-13")).toThrow();
  });
  it("adds months across year boundaries", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-01", -13)).toBe("2024-12");
    expect(addMonths("2026-05", 0)).toBe("2026-05");
    expect(monthsBetween("2026-11", "2027-01")).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(monthLabel("2026-04")).toBe("Apr 2026");
  });
  it("computes day differences", () => {
    expect(daysBetween("2026-12-16", "2026-12-20")).toBe(4);
    expect(daysBetween("2026-12-20", "2026-12-16")).toBe(-4);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2026-04-01", "2027-04-01")).toBe(365);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(inRange("2026-04-01", { start: "2026-04-01", end: "2026-04-30" })).toBe(true);
    expect(inRange("2026-05-01", { start: "2026-04-01", end: "2026-04-30" })).toBe(false);
  });
  it("validates dates", () => {
    expect(isValidDate("2026-02-29")).toBe(false);
    expect(isValidDate("2028-02-29")).toBe(true);
    expect(isValidDate("2026-2-9")).toBe(false);
    expect(() => daysBetween("2026-02-30", "2026-03-01")).toThrow(RangeError);
  });
  it("uses IST for today", () => {
    expect(todayIST(new Date("2026-12-16T18:29:59Z"))).toBe("2026-12-16");
    expect(todayIST(new Date("2026-12-16T18:30:00Z"))).toBe("2026-12-17");
    expect(todayIST(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01");
    expect(todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
