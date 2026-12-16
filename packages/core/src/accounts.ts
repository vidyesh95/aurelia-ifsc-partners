/**
 * Chart of accounts: the contract shared by core, db seeds, jobs and the UI.
 * Codes are stable identifiers; never renumber, only add.
 *
 * Sign convention: every ledger line has a non-negative `debit` and `credit`. An account's
 * "balance" is signed by its normal side: asset/expense = debit - credit,
 * liability/equity/income = credit - debit. Positive therefore means "the normal thing".
 */

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export type GstRole =
  | "input_cgst"
  | "input_sgst"
  | "input_igst"
  | "output_cgst"
  | "output_sgst"
  | "output_igst";

export interface AccountDef {
  code: string;
  name: string;
  type: AccountType;
  group: string;
  /** Real money you can spend (bank, cash). False/absent for money in transit. */
  isCash?: boolean;
  gstRole?: GstRole;
  /** Lines on this account carry a `memberId` (per-partner sub-ledger). */
  perMember?: boolean;
}

export const ACCOUNT_CODES = {
  BANK: "1000",
  CASH: "1010",
  RAZORPAY_CLEARING: "1100",
  INPUT_CGST: "1200",
  INPUT_SGST: "1210",
  INPUT_IGST: "1220",
  PREPAID: "1300",
  REIMBURSEMENTS_PAYABLE: "2000",
  OUTPUT_CGST: "2100",
  OUTPUT_SGST: "2110",
  OUTPUT_IGST: "2120",
  TDS_PAYABLE: "2200",
  DEFERRED_REVENUE: "2300",
  PARTNER_CAPITAL: "3000",
  PARTNER_DRAWINGS: "3100",
  RETAINED_EARNINGS: "3900",
  REV_SUBSCRIPTIONS: "4000",
  REV_COURSES: "4010",
  REV_LIVE_CLASSES: "4020",
  REV_ADSENSE: "4100",
  REV_SPONSORSHIPS: "4110",
  REV_AFFILIATE: "4120",
  REV_OTHER: "4900",
  EXP_VIDEO_PRODUCTION: "5000",
  EXP_EQUIPMENT: "5010",
  EXP_SOFTWARE: "5100",
  EXP_HOSTING: "5110",
  EXP_ADS_MARKETING: "5200",
  EXP_CONTRACTORS: "5300",
  EXP_SALARIES: "5310",
  EXP_GATEWAY_FEES: "5400",
  EXP_COMPLIANCE: "5500",
  EXP_BANK_CHARGES: "5600",
  EXP_OTHER: "5900",
} as const;

export type AccountCode = (typeof ACCOUNT_CODES)[keyof typeof ACCOUNT_CODES];

const C = ACCOUNT_CODES;

export const INDIA_DEFAULT_ACCOUNTS: readonly AccountDef[] = [
  { code: C.BANK, name: "Bank", type: "asset", group: "Cash & Bank", isCash: true },
  { code: C.CASH, name: "Cash in hand", type: "asset", group: "Cash & Bank", isCash: true },
  {
    code: C.RAZORPAY_CLEARING,
    name: "Razorpay clearing",
    type: "asset",
    group: "Cash & Bank",
    isCash: false,
  },
  {
    code: C.INPUT_CGST,
    name: "GST input CGST",
    type: "asset",
    group: "GST",
    gstRole: "input_cgst",
  },
  {
    code: C.INPUT_SGST,
    name: "GST input SGST",
    type: "asset",
    group: "GST",
    gstRole: "input_sgst",
  },
  {
    code: C.INPUT_IGST,
    name: "GST input IGST",
    type: "asset",
    group: "GST",
    gstRole: "input_igst",
  },
  { code: C.PREPAID, name: "Prepaid expenses", type: "asset", group: "Other assets" },

  {
    code: C.REIMBURSEMENTS_PAYABLE,
    name: "Reimbursements payable",
    type: "liability",
    group: "Payables",
    perMember: true,
  },
  {
    code: C.OUTPUT_CGST,
    name: "GST output CGST",
    type: "liability",
    group: "GST",
    gstRole: "output_cgst",
  },
  {
    code: C.OUTPUT_SGST,
    name: "GST output SGST",
    type: "liability",
    group: "GST",
    gstRole: "output_sgst",
  },
  {
    code: C.OUTPUT_IGST,
    name: "GST output IGST",
    type: "liability",
    group: "GST",
    gstRole: "output_igst",
  },
  { code: C.TDS_PAYABLE, name: "TDS payable", type: "liability", group: "Taxes payable" },
  {
    code: C.DEFERRED_REVENUE,
    name: "Deferred revenue",
    type: "liability",
    group: "Deferred revenue",
  },

  {
    code: C.PARTNER_CAPITAL,
    name: "Partner capital",
    type: "equity",
    group: "Partners' funds",
    perMember: true,
  },
  {
    code: C.PARTNER_DRAWINGS,
    name: "Partner drawings",
    type: "equity",
    group: "Partners' funds",
    perMember: true,
  },
  {
    code: C.RETAINED_EARNINGS,
    name: "Retained earnings",
    type: "equity",
    group: "Partners' funds",
  },

  { code: C.REV_SUBSCRIPTIONS, name: "Course subscriptions", type: "income", group: "Courses" },
  { code: C.REV_COURSES, name: "Course one-time sales", type: "income", group: "Courses" },
  { code: C.REV_LIVE_CLASSES, name: "Live classes & workshops", type: "income", group: "Courses" },
  { code: C.REV_ADSENSE, name: "YouTube AdSense", type: "income", group: "Content" },
  { code: C.REV_SPONSORSHIPS, name: "Sponsorships", type: "income", group: "Content" },
  { code: C.REV_AFFILIATE, name: "Affiliate income", type: "income", group: "Content" },
  { code: C.REV_OTHER, name: "Other income", type: "income", group: "Other income" },

  { code: C.EXP_VIDEO_PRODUCTION, name: "Video production", type: "expense", group: "Production" },
  { code: C.EXP_EQUIPMENT, name: "Equipment (small)", type: "expense", group: "Production" },
  { code: C.EXP_SOFTWARE, name: "Software & SaaS", type: "expense", group: "Software & hosting" },
  {
    code: C.EXP_HOSTING,
    name: "Cloudflare & hosting",
    type: "expense",
    group: "Software & hosting",
  },
  { code: C.EXP_ADS_MARKETING, name: "Ads & marketing", type: "expense", group: "Marketing" },
  { code: C.EXP_CONTRACTORS, name: "Contractors & freelancers", type: "expense", group: "People" },
  { code: C.EXP_SALARIES, name: "Salaries", type: "expense", group: "People" },
  {
    code: C.EXP_GATEWAY_FEES,
    name: "Payment gateway fees",
    type: "expense",
    group: "Fees & charges",
  },
  {
    code: C.EXP_COMPLIANCE,
    name: "Compliance (CA, GST, legal)",
    type: "expense",
    group: "Compliance",
  },
  { code: C.EXP_BANK_CHARGES, name: "Bank charges", type: "expense", group: "Fees & charges" },
  { code: C.EXP_OTHER, name: "Other expenses", type: "expense", group: "Other expenses" },
];

const BY_CODE: ReadonlyMap<string, AccountDef> = new Map(
  INDIA_DEFAULT_ACCOUNTS.map((a) => [a.code, a]),
);

/** Look up a default account. Returns `undefined` for unknown codes. */
export function accountByCode(code: string): AccountDef | undefined {
  return BY_CODE.get(code);
}

/** Which side increases the account: debit for asset/expense, credit otherwise. */
export function normalBalance(type: AccountType): "debit" | "credit" {
  return type === "asset" || type === "expense" ? "debit" : "credit";
}

/** Balance signed by the account's normal side (positive = normal). */
export function signedBalance(type: AccountType, debit: number, credit: number): number {
  return normalBalance(type) === "debit" ? debit - credit : credit - debit;
}
