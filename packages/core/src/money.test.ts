import { describe, expect, it } from "vite-plus/test";
import {
  allocate,
  applyBp,
  assertPaise,
  formatIndianInt,
  formatINR,
  mulDivRound,
  parseRupees,
  percentBp,
  roundDiv,
  sum,
} from "./money.ts";

describe("parseRupees", () => {
  it.each([
    ["11800", 1_180_000],
    ["11,800.5", 1_180_050],
    ["₹1,18,000.00", 11_800_000],
    ["-250", -25_000],
    ["-₹250", -25_000],
    ["₹-250", -25_000],
    ["+99", 9_900],
    ["Rs. 500", 50_000],
    [".5", 50],
    ["0.07", 7],
    ["1,00,00,000", 1_000_000_000],
    ["  42  ", 4_200],
    ["-0", 0],
  ])("parses %j", (input, expected) => {
    expect(parseRupees(input)).toBe(expected);
  });

  it("parses numbers without float drift", () => {
    expect(parseRupees(1180.5)).toBe(118_050);
    expect(parseRupees(19.99)).toBe(1_999);
    expect(parseRupees(-3)).toBe(-300);
  });

  it("never returns negative zero", () => {
    expect(Object.is(parseRupees("-0"), 0)).toBe(true);
  });

  it.each(["1.234", "abc", "", "₹", "1e5", "1.2.3", "--5", "12 34x", "NaN"])(
    "rejects %j",
    (input) => {
      expect(() => parseRupees(input)).toThrow(RangeError);
    },
  );

  it("rejects non-finite, exponent and >2-decimal numbers", () => {
    expect(() => parseRupees(Number.NaN)).toThrow();
    expect(() => parseRupees(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => parseRupees(1e21)).toThrow();
    expect(() => parseRupees(0.1 + 0.2)).toThrow();
  });

  it("rejects amounts beyond the safe integer range", () => {
    expect(() => parseRupees("99999999999999999999")).toThrow(/overflow/);
  });
});

describe("formatINR", () => {
  it("uses Indian grouping", () => {
    expect(formatINR(11_800_000)).toBe("₹1,18,000.00");
    expect(formatINR(123_456_789)).toBe("₹12,34,567.89");
    expect(formatINR(99_999)).toBe("₹999.99");
    expect(formatINR(0)).toBe("₹0.00");
    expect(formatINR(5)).toBe("₹0.05");
    expect(formatINR(100_000_000_000)).toBe("₹1,00,00,00,000.00");
  });

  it("handles negatives and sign option", () => {
    expect(formatINR(-25_000)).toBe("-₹250.00");
    expect(formatINR(25_000, { sign: true })).toBe("+₹250.00");
    expect(formatINR(0, { sign: true })).toBe("₹0.00");
    expect(formatINR(-25_000, { sign: true })).toBe("-₹250.00");
  });

  it("supports decimals with half-away-from-zero rounding", () => {
    expect(formatINR(12_350, { decimals: 0 })).toBe("₹124");
    expect(formatINR(12_349, { decimals: 0 })).toBe("₹123");
    expect(formatINR(-12_350, { decimals: 0 })).toBe("-₹124");
    expect(formatINR(12_345, { decimals: 1 })).toBe("₹123.5");
    expect(formatINR(99_999, { decimals: 0 })).toBe("₹1,000");
  });

  it("formats compact lakh / crore values", () => {
    expect(formatINR(95_000, { compact: true })).toBe("₹950");
    expect(formatINR(1_250_000, { compact: true })).toBe("₹12,500");
    expect(formatINR(11_800_000, { compact: true })).toBe("₹1.18 L");
    expect(formatINR(10_000_000, { compact: true })).toBe("₹1 L");
    expect(formatINR(3_400_000_000, { compact: true })).toBe("₹3.4 Cr");
    expect(formatINR(1_000_000_000, { compact: true })).toBe("₹1 Cr");
    expect(formatINR(-11_800_000, { compact: true })).toBe("-₹1.18 L");
    expect(formatINR(0, { compact: true })).toBe("₹0");
    expect(formatINR(11_800_000, { compact: true, sign: true })).toBe("+₹1.18 L");
  });

  it("promotes to the next unit when rounding crosses a boundary", () => {
    expect(formatINR(999_999_600, { compact: true })).toBe("₹1 Cr");
    expect(formatINR(9_999_960, { compact: true })).toBe("₹1 L");
  });

  it("rejects non-integers", () => {
    expect(() => formatINR(1.5)).toThrow(RangeError);
  });
});

describe("formatIndianInt", () => {
  it("groups digits", () => {
    expect(formatIndianInt(1_234_567)).toBe("12,34,567");
    expect(formatIndianInt(-999)).toBe("-999");
    expect(formatIndianInt(1000)).toBe("1,000");
  });
});

describe("sum", () => {
  it("adds variadic and array arguments", () => {
    expect(sum(1, 2, 3)).toBe(6);
    expect(sum([1, 2], 3, [4])).toBe(10);
    expect(sum()).toBe(0);
  });
  it("rejects non-integers", () => {
    expect(() => sum(1, 0.5)).toThrow(RangeError);
  });
});

describe("rounding helpers", () => {
  it("rounds half away from zero", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(5, -2)).toBe(-3);
    expect(roundDiv(1, 3)).toBe(0);
    expect(roundDiv(2, 3)).toBe(1);
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(applyBp(1_000_000, 1800)).toBe(180_000);
    expect(applyBp(3, 5000)).toBe(2);
  });
  it("is exact for large intermediates", () => {
    expect(mulDivRound(9_000_000_000_000_000, 10_000, 10_000)).toBe(9_000_000_000_000_000);
  });
  it("throws on zero divisor and bad inputs", () => {
    expect(() => roundDiv(1, 0)).toThrow();
    expect(() => assertPaise(0.1)).toThrow();
  });
});

describe("percentBp", () => {
  it("returns basis points rounded", () => {
    expect(percentBp(1, 3)).toBe(3333);
    expect(percentBp(2, 3)).toBe(6667);
    expect(percentBp(-1, 3)).toBe(-3333);
    expect(percentBp(1, 8)).toBe(1250);
    expect(percentBp(50, 50)).toBe(10_000);
  });
  it("is null when the whole is zero", () => {
    expect(percentBp(5, 0)).toBeNull();
  });
});

describe("allocate", () => {
  it("distributes remainders to the largest fractions", () => {
    expect(allocate(100, [3333, 3333, 3334])).toEqual([33, 33, 34]);
    expect(allocate(10_001, [7000, 3000])).toEqual([7001, 3000]);
  });
  it("breaks ties towards the lower index", () => {
    expect(allocate(10_001, [5000, 5000])).toEqual([5001, 5000]);
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
  });
  it("handles zero weights, zero totals and negatives", () => {
    expect(allocate(100, [0, 10_000])).toEqual([0, 100]);
    expect(allocate(0, [1, 2])).toEqual([0, 0]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
  });
  it("always sums exactly to the total", () => {
    let seed = 12345;
    const rand = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let i = 0; i < 500; i++) {
      const total = rand(2_000_000_000) - 1_000_000_000;
      const weights = Array.from({ length: 1 + rand(7) }, () => rand(10_001));
      if (Math.max(...weights) === 0) weights[0] = 1;
      const parts = allocate(total, weights);
      expect(sum(parts)).toBe(total);
      parts.forEach((p, idx) => {
        if (weights[idx] === 0) expect(p).toBe(0);
      });
    }
  });
  it("rejects invalid input", () => {
    expect(() => allocate(100, [])).toThrow();
    expect(() => allocate(100, [0, 0])).toThrow();
    expect(() => allocate(100, [-1, 2])).toThrow();
    expect(() => allocate(1.5, [1])).toThrow();
  });
});
