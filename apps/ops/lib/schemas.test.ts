import { describe, expect, it } from "vite-plus/test";
import { expenseSchema, formToObject, parseDuration, rupeesToPaise, taskSchema } from "./schemas";

describe("parseDuration", () => {
  it.each([
    ["1:30", 90],
    ["0:05", 5],
    ["1.5", 90],
    ["2", 120],
    ["90m", 90],
    ["2h", 120],
    ["2h 15m", 135],
  ])("%s -> %i minutes", (input, minutes) => {
    expect(parseDuration(input)).toBe(minutes);
  });
  it.each(["", "abc", "0", "1:75", "25:00", "-1"])("rejects %j", (input) => {
    expect(() => parseDuration(input)).toThrow(RangeError);
  });
});

describe("rupeesToPaise", () => {
  it("converts exactly", () => {
    expect(rupeesToPaise("11800", "a")).toBe(1_180_000);
    expect(rupeesToPaise("0.10", "a")).toBe(10);
    expect(rupeesToPaise("0", "a", { allowZero: true })).toBe(0);
  });
  it("rejects zero, negative and junk", () => {
    expect(() => rupeesToPaise("0", "a")).toThrow();
    expect(() => rupeesToPaise("-5", "a")).toThrow();
    expect(() => rupeesToPaise("1.234", "a")).toThrow();
  });
});

describe("schemas", () => {
  it("expense accepts API-style input and coerces form checkboxes", () => {
    const parsed = expenseSchema.parse({
      amountRupees: "10",
      expenseAccount: "5100",
      memo: "x",
      amountIncludesGst: "on",
      gstRateBp: "1800",
    });
    expect(parsed.amountIncludesGst).toBe(true);
    expect(parsed.gstRateBp).toBe(1800);
    expect(parsed.paidBy).toBe("business");
  });
  it("rejects bad GST rates and dates", () => {
    expect(() =>
      expenseSchema.parse({
        amountRupees: "10",
        expenseAccount: "5100",
        memo: "x",
        gstRateBp: 99999,
      }),
    ).toThrow();
    expect(() =>
      expenseSchema.parse({
        amountRupees: "10",
        expenseAccount: "5100",
        memo: "x",
        date: "2026-02-30",
      }),
    ).toThrow();
  });
  it("task recurrence is validated", () => {
    expect(taskSchema.safeParse({ title: "t", recurrence: "weekly:1" }).success).toBe(true);
    expect(taskSchema.safeParse({ title: "t", recurrence: "yearly" }).success).toBe(false);
  });
  it("formToObject drops empty fields, files and action plumbing", () => {
    const fd = new FormData();
    fd.set("a", " x ");
    fd.set("b", "");
    fd.set("$ACTION_ID_1", "z");
    fd.set("f", new File(["x"], "x.txt"));
    expect(formToObject(fd)).toEqual({ a: "x" });
  });
});
