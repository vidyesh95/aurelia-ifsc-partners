import { describe, expect, it } from "vite-plus/test";
import {
  bankRefs,
  parseAdsenseCsv,
  parseBankCsv,
  parseFlexibleDate,
  parseMoneyCell,
  parseMonth,
  parseRazorpaySettlementCsv,
  parseYoutubeStudioCsv,
  sha256Hex,
  suggestBankAccount,
  suggestPartner,
  bankOccurrences,
  bankRef,
} from "./csv";

describe("parseFlexibleDate", () => {
  it("reads common Indian formats", () => {
    expect(parseFlexibleDate("2026-12-10")).toBe("2026-12-10");
    expect(parseFlexibleDate("10/12/2026")).toBe("2026-12-10");
    expect(parseFlexibleDate("10-12-26")).toBe("2026-12-10");
    expect(parseFlexibleDate("10 Dec 2026")).toBe("2026-12-10");
    expect(parseFlexibleDate("Dec 10, 2026")).toBe("2026-12-10");
    expect(parseFlexibleDate("2026-12-10 14:22:11")).toBe("2026-12-10");
  });
  it("rejects impossible dates", () => {
    expect(parseFlexibleDate("31/02/2026")).toBeNull();
    expect(parseFlexibleDate("hello")).toBeNull();
    expect(parseFlexibleDate("")).toBeNull();
  });
});

describe("parseMoneyCell / parseMonth", () => {
  it("parses rupee text to paise", () => {
    expect(parseMoneyCell("1,234.50")).toBe(123_450);
    expect(parseMoneyCell("(500.00)")).toBe(-50_000);
    expect(parseMoneyCell("")).toBeNull();
    expect(parseMoneyCell("abc")).toBeNull();
  });
  it("parses months", () => {
    expect(parseMonth("Nov 2026")).toBe("2026-11");
    expect(parseMonth("2026-11-01")).toBe("2026-11");
    expect(parseMonth("13/2026")).toBeNull();
  });
});

const BANK = `Date,Narration,Withdrawal Amt.,Deposit Amt.,Balance
10/11/2026,UPI-CLOUDFLARE HOSTING,"1,180.00",,50000
11/11/2026,NEFT RAZORPAY SETTLEMENT,,"25,000.00",75000
bad-date,whatever,10,,0
12/11/2026,Both filled,5,5,0
`;

describe("parseBankCsv", () => {
  it("detects columns, reads rows and reports problems", () => {
    const r = parseBankCsv(BANK);
    expect(r.mapping).toMatchObject({
      date: "Date",
      narration: "Narration",
      debit: "Withdrawal Amt.",
      credit: "Deposit Amt.",
    });
    expect(r.rows).toEqual([
      {
        line: 2,
        date: "2026-11-10",
        narration: "UPI-CLOUDFLARE HOSTING",
        amount: 118_000,
        direction: "debit",
      },
      {
        line: 3,
        date: "2026-11-11",
        narration: "NEFT RAZORPAY SETTLEMENT",
        amount: 2_500_000,
        direction: "credit",
      },
    ]);
    expect(r.problems.map((p) => p.line)).toEqual([4, 5]);
  });
  it("honours a manual mapping", () => {
    const csv = "when,what,out,in\n2026-11-10,Thing,100,\n";
    const r = parseBankCsv(csv, { date: "when", narration: "what", debit: "out", credit: "in" });
    expect(r.rows).toHaveLength(1);
  });
  it("asks for a mapping when columns are unknown", () => {
    const r = parseBankCsv("a,b,c\n1,2,3\n");
    expect(r.rows).toHaveLength(0);
    expect(r.problems[0]?.message).toMatch(/Map the/);
  });
});

describe("bank refs and duplicate detection", () => {
  it("is deterministic and distinguishes repeats inside one file", async () => {
    const rows = parseBankCsv(
      `Date,Narration,Debit,Credit\n2026-11-10,Same,10,\n2026-11-10,Same,10,\n2026-11-10,Other,10,\n`,
    ).rows;
    const a = await bankRefs(rows);
    const b = await bankRefs(rows);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(3);
    expect(a[1]).toBe(`${a[0]}:2`);
    expect(a[0]).toMatch(/^bank:[0-9a-f]{64}$/);
    expect(a[0]).toBe(`bank:${await sha256Hex("2026-11-10|1000|Same")}`);
  });
  it("suggests accounts from narration", () => {
    expect(suggestBankAccount("CLOUDFLARE INC", "debit")).toBe("5110");
    expect(suggestBankAccount("RAZORPAY SETTLEMENT", "credit")).toBe("1100");
    expect(suggestBankAccount("random", "debit")).toBe("5900");
  });
  it("matches whole words only: coffee is not a fee, leads is not an ad", () => {
    expect(suggestBankAccount("UPI Starbucks coffee", "debit")).toBe("5900");
    expect(suggestBankAccount("Coffee fund", "debit")).toBe("5900");
    expect(suggestBankAccount("Paid for leads list", "debit")).toBe("5900");
    expect(suggestBankAccount("Downloads of loaded gadgets", "debit")).toBe("5900");
    expect(suggestBankAccount("Metadata", "debit")).toBe("5900"); // "ca"/"ads" inside a word
    expect(suggestBankAccount("Hosting renewal", "debit")).toBe("5110");
    expect(suggestBankAccount("Hostingbill", "debit")).toBe("5900");
  });
  it("still matches the real words", () => {
    expect(suggestBankAccount("Annual fee", "debit")).toBe("5600");
    expect(suggestBankAccount("SMS charges Q3", "debit")).toBe("5600");
    expect(suggestBankAccount("Processing fees", "debit")).toBe("5600");
    expect(suggestBankAccount("Meta ADS invoice", "debit")).toBe("5200");
    expect(suggestBankAccount("Google Ads", "debit")).toBe("5200");
    expect(suggestBankAccount("Ad spend", "debit")).toBe("5200");
    expect(suggestBankAccount("GST payment", "debit")).toBe("5500");
    expect(suggestBankAccount("Freelancer payout", "debit")).toBe("5300");
  });
  it("finds the partner named in a narration, only when exactly one matches", () => {
    const members = [
      { id: "m1", name: "Asha Rao", type: "partner" },
      { id: "m2", name: "Vik Iyer", type: "partner" },
      { id: "m3", name: "Dev Shah", type: "employee" },
    ];
    expect(suggestPartner("UPI/ASHA RAO/transfer", members)).toBe("m1");
    expect(suggestPartner("NEFT-Vik  Iyer-drawings", members)).toBe("m2");
    expect(suggestPartner("transfer to Dev Shah", members)).toBeNull(); // not a partner
    expect(suggestPartner("Asha Rao and Vik Iyer", members)).toBeNull(); // ambiguous
    expect(suggestPartner("Ashaa Rao", members)).toBeNull();
  });
  it("numbers identical rows and builds the same refs row by row", async () => {
    const rows = [
      { line: 2, date: "2026-11-10", amount: 100, narration: "A", direction: "debit" as const },
      { line: 3, date: "2026-11-10", amount: 100, narration: "A", direction: "debit" as const },
      { line: 4, date: "2026-11-10", amount: 200, narration: "A", direction: "debit" as const },
    ];
    expect(bankOccurrences(rows)).toEqual([1, 2, 1]);
    const refs = await bankRefs(rows);
    expect(refs[0]).toBe(await bankRef(rows[0]!, 1));
    expect(refs[1]).toBe(`${refs[0]}:2`);
    expect(refs[2]).not.toBe(refs[0]);
  });
});

describe("parseRazorpaySettlementCsv", () => {
  it("reads id, amount and date", () => {
    const csv = `settlement_id,amount,settled_at\nsetl_ABC123,"1,500.00",2026-11-12 10:00:00\nsetl_BAD,xx,2026-11-12\n`;
    const r = parseRazorpaySettlementCsv(csv);
    expect(r.rows).toEqual([
      { line: 2, settlementId: "setl_ABC123", amount: 150_000, date: "2026-11-12" },
    ]);
    expect(r.problems).toHaveLength(1);
  });
  it("explains when the file is something else", () => {
    expect(parseRazorpaySettlementCsv("foo,bar\n1,2\n").problems[0]?.message).toMatch(/Razorpay/);
  });
});

describe("parseAdsenseCsv", () => {
  it("sums rows per month and ignores totals", () => {
    const csv = `Month,Estimated revenue (INR)\nNov 2026,"1,000.50"\nNov 2026,99.50\nDec 2026,0\nTotal,9999\n`;
    const r = parseAdsenseCsv(csv);
    expect(r.rows).toEqual([{ line: 2, month: "2026-11", amount: 110_000 }]);
    expect(r.problems).toHaveLength(0);
  });
});

describe("parseYoutubeStudioCsv", () => {
  it("reads per-video metrics", () => {
    const csv = `Content,Video title,Views,Watch time (hours),Subscribers\nabc123,Intro,"1,200",10.5,+7\nTotal,,1200,10.5,7\n`;
    const r = parseYoutubeStudioCsv(csv);
    expect(r.hasDateColumn).toBe(false);
    expect(r.rows).toEqual([
      {
        line: 2,
        videoId: "abc123",
        title: "Intro",
        date: null,
        views: 1200,
        watchMinutes: 630,
        subsGained: 7,
      },
    ]);
  });
});
