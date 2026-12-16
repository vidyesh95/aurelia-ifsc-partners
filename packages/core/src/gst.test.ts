import { describe, expect, it } from "vite-plus/test";
import {
  fromExclusive,
  fromInclusive,
  GST_RATES_BP,
  GST_STATE_CODES,
  GST_STATES,
  split,
  supplyType,
} from "./gst.ts";
import { parseRupees } from "./money.ts";

describe("GST amounts", () => {
  it("splits an inclusive total: Rs 11,800 at 18%", () => {
    expect(fromInclusive(parseRupees("11800"), 1800)).toEqual({ taxable: 1_000_000, tax: 180_000 });
  });
  it("adds tax to an exclusive amount", () => {
    expect(fromExclusive(1_000_000, 1800)).toEqual({ total: 1_180_000, tax: 180_000 });
  });
  it("handles the 0% slab and other slabs", () => {
    expect(fromInclusive(5_000, 0)).toEqual({ taxable: 5_000, tax: 0 });
    expect(fromExclusive(5_000, 0)).toEqual({ total: 5_000, tax: 0 });
    expect(fromInclusive(10_500, 500)).toEqual({ taxable: 10_000, tax: 500 });
    expect(fromExclusive(10_000, 4000)).toEqual({ total: 14_000, tax: 4_000 });
    expect(GST_RATES_BP).toEqual([0, 500, 1800, 4000]);
  });
  it("accepts non-standard integer rates", () => {
    expect(fromExclusive(10_000, 1200)).toEqual({ total: 11_200, tax: 1_200 });
  });
  it("always keeps taxable + tax === total and rounds half away from zero", () => {
    const r = fromInclusive(10_001, 1800);
    expect(r).toEqual({ taxable: 8_475, tax: 1_526 });
    expect(fromExclusive(3, 5000)).toEqual({ total: 5, tax: 2 });
    expect(fromExclusive(1, 1800)).toEqual({ total: 1, tax: 0 });
    for (let total = 1; total < 3000; total += 7) {
      const x = fromInclusive(total, 1800);
      expect(x.taxable + x.tax).toBe(total);
    }
  });
  it("supports negative amounts (credit notes)", () => {
    expect(fromInclusive(-1_180_000, 1800)).toEqual({ taxable: -1_000_000, tax: -180_000 });
  });
  it("rejects invalid rates and amounts", () => {
    expect(() => fromInclusive(100, -1)).toThrow();
    expect(() => fromInclusive(100, 18.5)).toThrow();
    expect(() => fromExclusive(10.5, 1800)).toThrow();
  });
});

describe("split", () => {
  it("splits intra-state equally", () => {
    expect(split(180_000, "intra")).toEqual({ cgst: 90_000, sgst: 90_000, igst: 0 });
  });
  it("gives the odd paisa to CGST", () => {
    expect(split(18_001, "intra")).toEqual({ cgst: 9_001, sgst: 9_000, igst: 0 });
    expect(split(1, "intra")).toEqual({ cgst: 1, sgst: 0, igst: 0 });
    expect(split(-3, "intra")).toEqual({ cgst: -2, sgst: -1, igst: 0 });
  });
  it("puts everything in IGST for inter-state", () => {
    expect(split(180_001, "inter")).toEqual({ cgst: 0, sgst: 0, igst: 180_001 });
    expect(split(0, "intra")).toEqual({ cgst: 0, sgst: 0, igst: 0 });
  });
});

describe("state codes", () => {
  it("covers codes 01 to 38", () => {
    for (let i = 1; i <= 38; i++) expect(GST_STATE_CODES[String(i).padStart(2, "0")]).toBeTruthy();
    expect(GST_STATES).toHaveLength(38);
    expect(GST_STATE_CODES["27"]).toBe("Maharashtra");
    expect(GST_STATE_CODES["29"]).toBe("Karnataka");
  });
  it("derives supply type", () => {
    expect(supplyType("27", "27")).toBe("intra");
    expect(supplyType("27", "29")).toBe("inter");
    expect(supplyType("7", "07")).toBe("intra");
  });
  it("throws on unknown codes", () => {
    expect(() => supplyType("27", "99")).toThrow(/Unknown GST state code/);
  });
});
