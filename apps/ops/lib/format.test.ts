import { describe, expect, it } from "vite-plus/test";
import {
  addFy,
  formatDay,
  formatINR,
  formatPercent,
  fyMonths,
  fyOf,
  fyOptions,
  groupIndian,
  isFyLabel,
  resolveFy,
  todayIST,
} from "./format";

describe("formatINR", () => {
  it("uses Indian grouping", () => {
    expect(formatINR(11_800_000)).toBe("₹1,18,000.00");
    expect(formatINR(11_800_000, { decimals: 0 })).toBe("₹1,18,000");
    expect(groupIndian("12345678")).toBe("1,23,45,678");
    expect(formatINR(0)).toBe("₹0.00");
  });
  it("handles negatives and signs", () => {
    expect(formatINR(-25_000)).toBe("-₹250.00");
    expect(formatINR(25_000, { sign: true })).toBe("+₹250.00");
    expect(formatINR(0, { sign: true })).toBe("₹0.00");
  });
  it("compacts to lakh and crore", () => {
    expect(formatINR(11_800_000, { compact: true })).toBe("₹1.18 L");
    expect(formatINR(34_000_000_00, { compact: true })).toBe("₹3.4 Cr");
    expect(formatINR(95_000, { compact: true })).toBe("₹950");
    expect(formatINR(-11_800_000, { compact: true })).toBe("-₹1.18 L");
  });
  it("rejects non-integer paise", () => {
    expect(() => formatINR(1.5)).toThrow();
  });
});

describe("financial year helpers", () => {
  it("labels the FY from April", () => {
    expect(fyOf("2027-03-31")).toBe("2026-27");
    expect(fyOf("2027-04-01")).toBe("2027-28");
    expect(fyOf("2026-12-16")).toBe("2026-27");
  });
  it("lists April to March", () => {
    const months = fyMonths("2026-27");
    expect(months[0]).toBe("2026-04");
    expect(months[11]).toBe("2027-03");
    expect(months).toHaveLength(12);
  });
  it("validates labels and resolves the param", () => {
    expect(isFyLabel("2026-27")).toBe(true);
    expect(isFyLabel("2026-28")).toBe(false);
    expect(resolveFy("2025-26", "2026-12-16")).toBe("2025-26");
    expect(resolveFy("garbage", "2026-12-16")).toBe("2026-27");
    expect(resolveFy(undefined, "2026-12-16")).toBe("2026-27");
    expect(addFy("2026-27", -1)).toBe("2025-26");
    expect(fyOptions("2026-12-16")).toEqual(["2026-27", "2025-26", "2024-25"]);
  });
  it("converts to IST dates", () => {
    expect(todayIST(new Date("2026-12-15T20:00:00Z"))).toBe("2026-12-16");
  });
});

describe("misc formatters", () => {
  it("formats days and percents", () => {
    expect(formatDay("2026-12-16")).toBe("Wed 16 Dec");
    expect(formatPercent(12.345)).toBe("12.3%");
    expect(formatPercent(-3, { sign: true })).toBe("-3.0%");
    expect(formatPercent(null)).toBe("-");
  });
});
