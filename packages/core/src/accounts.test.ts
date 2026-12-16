import { describe, expect, it } from "vite-plus/test";
import {
  ACCOUNT_CODES,
  accountByCode,
  INDIA_DEFAULT_ACCOUNTS,
  normalBalance,
  signedBalance,
} from "./accounts.ts";

describe("chart of accounts", () => {
  it("has unique codes and every named constant exists", () => {
    const codes = INDIA_DEFAULT_ACCOUNTS.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of Object.values(ACCOUNT_CODES)) expect(accountByCode(code)).toBeDefined();
    expect(Object.keys(ACCOUNT_CODES).length).toBe(codes.length);
  });
  it("uses the numbering ranges for each type", () => {
    const prefix = { asset: "1", liability: "2", equity: "3", income: "4", expense: "5" } as const;
    for (const a of INDIA_DEFAULT_ACCOUNTS) expect(a.code.startsWith(prefix[a.type])).toBe(true);
  });
  it("flags cash accounts, per-member accounts and GST roles", () => {
    expect(INDIA_DEFAULT_ACCOUNTS.filter((a) => a.isCash).map((a) => a.code)).toEqual([
      "1000",
      "1010",
    ]);
    expect(accountByCode("1100")?.isCash).toBe(false);
    expect(INDIA_DEFAULT_ACCOUNTS.filter((a) => a.perMember).map((a) => a.code)).toEqual([
      "2000",
      "3000",
      "3100",
    ]);
    const roles = INDIA_DEFAULT_ACCOUNTS.map((a) => a.gstRole).filter(Boolean);
    expect(new Set(roles).size).toBe(6);
    expect(accountByCode("1220")?.gstRole).toBe("input_igst");
    expect(accountByCode("2110")?.gstRole).toBe("output_sgst");
  });
  it("looks up by code", () => {
    expect(accountByCode(ACCOUNT_CODES.BANK)?.name).toBe("Bank");
    expect(accountByCode("9999")).toBeUndefined();
  });
  it("knows the normal balance side", () => {
    expect(normalBalance("asset")).toBe("debit");
    expect(normalBalance("expense")).toBe("debit");
    for (const t of ["liability", "equity", "income"] as const)
      expect(normalBalance(t)).toBe("credit");
    expect(signedBalance("asset", 10, 3)).toBe(7);
    expect(signedBalance("income", 3, 10)).toBe(7);
  });
});
