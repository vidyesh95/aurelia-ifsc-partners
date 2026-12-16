/**
 * Double-entry builders and validation.
 *
 * The UI exposes simple forms ("I earned X", "I paid Y"); each form calls one builder here and
 * gets back a balanced `EntryDraft` that the db layer can persist as-is.
 *
 * Conventions:
 * - Every line has non-negative integer `debit` / `credit` paise and exactly one of them is > 0.
 *   Builders drop zero-value lines (e.g. no GST lines at 0%).
 * - Builders validate their own output with `assertBalanced`, so a returned entry is always valid.
 * - GST: `amountIncludesGst` says whether `amount` already contains tax. When
 *   `gstRegistered: false` (default true) no GST lines are produced and `amount` is taken as the
 *   full figure on both sides.
 */
import { ACCOUNT_CODES, INDIA_DEFAULT_ACCOUNTS, type AccountDef } from "./accounts.ts";
import { isValidDate } from "./fy.ts";
import { fromExclusive, fromInclusive, split, type GstSplit, type SupplyType } from "./gst.ts";
import { assertPaise, type Paise } from "./money.ts";

export type EntrySource = "manual" | "razorpay" | "import" | "youtube" | "system";

export interface LineDraft {
  accountCode: string;
  debit: Paise;
  credit: Paise;
  memberId?: string;
  productId?: string;
  gstRateBp?: number;
  memo?: string;
}

export interface EntryDraft {
  date: string;
  memo: string;
  source: EntrySource;
  externalRef?: string;
  counterpartyId?: string;
  lines: LineDraft[];
}

export class LedgerError extends Error {
  readonly errors: readonly string[];
  constructor(errors: readonly string[]) {
    super(`Invalid ledger entry: ${errors.join("; ")}`);
    this.name = "LedgerError";
    this.errors = errors;
  }
}

/**
 * Returns a list of human-readable problems; an empty list means the entry is valid.
 * Checks: date format, at least 2 lines, per-line amounts (non-negative safe integers, exactly
 * one side set), account codes exist in `accounts`, and total debits equal total credits.
 */
export function validateEntry(
  entry: EntryDraft,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): string[] {
  const errors: string[] = [];
  if (!isValidDate(entry.date)) errors.push(`invalid date "${entry.date}" (expected YYYY-MM-DD)`);
  if (entry.lines.length < 2) errors.push("an entry needs at least 2 lines");

  const known = new Set(accounts.map((a) => a.code));
  let debits = 0;
  let credits = 0;
  let amountsOk = true;
  entry.lines.forEach((line, i) => {
    const n = i + 1;
    const validAmount = (v: number): boolean => Number.isSafeInteger(v) && v >= 0;
    if (!validAmount(line.debit) || !validAmount(line.credit)) {
      errors.push(`line ${n}: amounts must be non-negative whole paise`);
      amountsOk = false;
    } else if (line.debit > 0 && line.credit > 0) {
      errors.push(`line ${n}: a line cannot have both a debit and a credit`);
    } else if (line.debit === 0 && line.credit === 0) {
      errors.push(`line ${n}: a line must have a debit or a credit`);
    }
    if (!known.has(line.accountCode))
      errors.push(`line ${n}: unknown account code "${line.accountCode}"`);
    if (amountsOk) {
      debits += line.debit;
      credits += line.credit;
    }
  });
  if (amountsOk && debits !== credits) {
    errors.push(`debits (${debits}) do not equal credits (${credits})`);
  }
  return errors;
}

/** Throws `LedgerError` (with `.errors`) when `validateEntry` finds any problem. */
export function assertBalanced(
  entry: EntryDraft,
  accounts: readonly AccountDef[] = INDIA_DEFAULT_ACCOUNTS,
): void {
  const errors = validateEntry(entry, accounts);
  if (errors.length > 0) throw new LedgerError(errors);
}

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

interface CommonOptions {
  /** Defaults to "manual" (or "razorpay" for the razorpay builders). */
  source?: EntrySource;
  externalRef?: string;
  counterpartyId?: string;
  /** Chart of accounts used to validate the result. Defaults to `INDIA_DEFAULT_ACCOUNTS`. */
  accounts?: readonly AccountDef[];
}

const C = ACCOUNT_CODES;

function dr(accountCode: string, amount: Paise, extra: Partial<LineDraft> = {}): LineDraft[] {
  return amount === 0 ? [] : [{ accountCode, debit: amount, credit: 0, ...extra }];
}

function cr(accountCode: string, amount: Paise, extra: Partial<LineDraft> = {}): LineDraft[] {
  return amount === 0 ? [] : [{ accountCode, debit: 0, credit: amount, ...extra }];
}

function outputTaxLines(tax: GstSplit, side: "credit" | "debit", rateBp: number): LineDraft[] {
  const make = side === "credit" ? cr : dr;
  const extra = { gstRateBp: rateBp };
  return [
    ...make(C.OUTPUT_CGST, tax.cgst, extra),
    ...make(C.OUTPUT_SGST, tax.sgst, extra),
    ...make(C.OUTPUT_IGST, tax.igst, extra),
  ];
}

function inputTaxLines(tax: GstSplit, rateBp: number): LineDraft[] {
  const extra = { gstRateBp: rateBp };
  return [
    ...dr(C.INPUT_CGST, tax.cgst, extra),
    ...dr(C.INPUT_SGST, tax.sgst, extra),
    ...dr(C.INPUT_IGST, tax.igst, extra),
  ];
}

function positive(value: number, label: string): void {
  assertPaise(value, label);
  if (value <= 0) throw new RangeError(`${label} must be greater than zero`);
}

function nonNegative(value: number, label: string): void {
  assertPaise(value, label);
  if (value < 0) throw new RangeError(`${label} must not be negative`);
}

function finish(entry: EntryDraft, opts: CommonOptions): EntryDraft {
  if (opts.externalRef !== undefined) entry.externalRef = opts.externalRef;
  if (opts.counterpartyId !== undefined) entry.counterpartyId = opts.counterpartyId;
  assertBalanced(entry, opts.accounts);
  return entry;
}

interface GstOptions {
  /** Default true. When false: no GST lines; `amount` is the full figure. */
  gstRegistered?: boolean;
}

interface GstInputs {
  amount: Paise;
  amountIncludesGst: boolean;
  gstRateBp?: number;
  supply?: SupplyType;
}

function resolveGst(
  input: GstInputs,
  gstRegistered: boolean,
): { taxable: Paise; total: Paise; tax: GstSplit; rateBp: number } {
  if (!gstRegistered) {
    return {
      taxable: input.amount,
      total: input.amount,
      tax: { cgst: 0, sgst: 0, igst: 0 },
      rateBp: 0,
    };
  }
  if (input.gstRateBp === undefined || input.supply === undefined) {
    throw new TypeError("gstRateBp and supply are required when gstRegistered is true");
  }
  const rateBp = input.gstRateBp;
  const parts = input.amountIncludesGst
    ? (() => {
        const r = fromInclusive(input.amount, rateBp);
        return { taxable: r.taxable, total: input.amount, tax: r.tax };
      })()
    : (() => {
        const r = fromExclusive(input.amount, rateBp);
        return { taxable: input.amount, total: r.total, tax: r.tax };
      })();
  return {
    taxable: parts.taxable,
    total: parts.total,
    tax: split(parts.tax, input.supply),
    rateBp,
  };
}

export interface IncomeParams extends CommonOptions, GstOptions {
  date: string;
  memo: string;
  amount: Paise;
  amountIncludesGst: boolean;
  /** Required when `gstRegistered` (default). */
  gstRateBp?: number;
  /** Required when `gstRegistered` (default). Use `supplyType()` to derive it. */
  supply?: SupplyType;
  revenueAccount: string;
  depositAccount?: string;
  productId?: string;
}

/** Money received for sales: Dr deposit (total); Cr revenue (taxable); Cr GST output (split). */
export function income(p: IncomeParams): EntryDraft {
  positive(p.amount, "amount");
  const g = resolveGst(p, p.gstRegistered ?? true);
  const product = p.productId === undefined ? {} : { productId: p.productId };
  return finish(
    {
      date: p.date,
      memo: p.memo,
      source: p.source ?? "manual",
      lines: [
        ...dr(p.depositAccount ?? C.BANK, g.total),
        ...cr(p.revenueAccount, g.taxable, {
          ...product,
          ...(g.rateBp ? { gstRateBp: g.rateBp } : {}),
        }),
        ...outputTaxLines(g.tax, "credit", g.rateBp),
      ],
    },
    p,
  );
}

export type PaidBy = { kind: "business"; account?: string } | { kind: "member"; memberId: string };

export interface ExpenseParams extends CommonOptions, GstOptions {
  date: string;
  memo: string;
  amount: Paise;
  amountIncludesGst: boolean;
  gstRateBp?: number;
  supply?: SupplyType;
  /** Claim GST input tax credit. When false the GST is part of the expense cost. */
  claimInputCredit: boolean;
  expenseAccount: string;
  paidBy: PaidBy;
  productId?: string;
}

/**
 * A cost: Dr expense (taxable, or the full total when no ITC is claimed); Dr GST input (split,
 * only when claiming ITC); Cr bank (or the chosen account), or Cr 2000 Reimbursements payable
 * tagged with the member who paid out of pocket.
 */
export function expense(p: ExpenseParams): EntryDraft {
  positive(p.amount, "amount");
  const registered = p.gstRegistered ?? true;
  const g = resolveGst(p, registered);
  const claim = registered && p.claimInputCredit;
  const product = p.productId === undefined ? {} : { productId: p.productId };
  const rate = g.rateBp ? { gstRateBp: g.rateBp } : {};
  const paidBy = p.paidBy;
  return finish(
    {
      date: p.date,
      memo: p.memo,
      source: p.source ?? "manual",
      lines: [
        ...dr(p.expenseAccount, claim ? g.taxable : g.total, { ...product, ...rate }),
        ...(claim ? inputTaxLines(g.tax, g.rateBp) : []),
        ...(paidBy.kind === "member"
          ? cr(C.REIMBURSEMENTS_PAYABLE, g.total, { memberId: paidBy.memberId })
          : cr(paidBy.account ?? C.BANK, g.total)),
      ],
    },
    p,
  );
}

export interface CapitalInParams extends CommonOptions {
  date: string;
  memberId: string;
  amount: Paise;
  depositAccount?: string;
  memo?: string;
}

/** A partner puts money in: Dr bank; Cr 3000 Partner capital (memberId). */
export function capitalIn(p: CapitalInParams): EntryDraft {
  positive(p.amount, "amount");
  return finish(
    {
      date: p.date,
      memo: p.memo ?? "Partner capital introduced",
      source: p.source ?? "manual",
      lines: [
        ...dr(p.depositAccount ?? C.BANK, p.amount),
        ...cr(C.PARTNER_CAPITAL, p.amount, { memberId: p.memberId }),
      ],
    },
    p,
  );
}

export interface DrawingParams extends CommonOptions {
  date: string;
  memberId: string;
  amount: Paise;
  fromAccount?: string;
  memo?: string;
}

/** A partner takes money out: Dr 3100 Partner drawings (memberId); Cr bank. */
export function drawing(p: DrawingParams): EntryDraft {
  positive(p.amount, "amount");
  return finish(
    {
      date: p.date,
      memo: p.memo ?? "Partner drawing",
      source: p.source ?? "manual",
      lines: [
        ...dr(C.PARTNER_DRAWINGS, p.amount, { memberId: p.memberId }),
        ...cr(p.fromAccount ?? C.BANK, p.amount),
      ],
    },
    p,
  );
}

export interface ReimburseParams extends CommonOptions {
  date: string;
  memberId: string;
  amount: Paise;
  fromAccount?: string;
  memo?: string;
}

/** Pay back a partner who paid for something personally: Dr 2000 (memberId); Cr bank. */
export function reimburse(p: ReimburseParams): EntryDraft {
  positive(p.amount, "amount");
  return finish(
    {
      date: p.date,
      memo: p.memo ?? "Reimbursement to partner",
      source: p.source ?? "manual",
      lines: [
        ...dr(C.REIMBURSEMENTS_PAYABLE, p.amount, { memberId: p.memberId }),
        ...cr(p.fromAccount ?? C.BANK, p.amount),
      ],
    },
    p,
  );
}

export interface RazorpayPaymentParams extends CommonOptions, GstOptions {
  date: string;
  paymentId: string;
  /** What the customer paid, GST included. */
  gross: Paise;
  /** Razorpay's fee, before its GST. */
  fee: Paise;
  /** GST Razorpay charged on its fee (booked as IGST input credit). */
  feeTax: Paise;
  /** GST rate on the sale itself. */
  gstRateBp?: number;
  supply?: SupplyType;
  revenueAccount: string;
  productId?: string;
  memo?: string;
}

/**
 * A customer payment captured by Razorpay. Gross is GST-inclusive.
 * Dr 1100 Razorpay clearing (gross - fee - feeTax); Dr 5400 fee; Dr 1220 input IGST (feeTax);
 * Cr revenue (taxable part of gross); Cr GST output (split).
 * When `gstRegistered` is false the sale carries no GST and the fee tax is expensed with the fee.
 */
export function razorpayPayment(p: RazorpayPaymentParams): EntryDraft {
  positive(p.gross, "gross");
  nonNegative(p.fee, "fee");
  nonNegative(p.feeTax, "feeTax");
  if (p.fee + p.feeTax > p.gross) throw new RangeError("fee + feeTax cannot exceed gross");
  const registered = p.gstRegistered ?? true;
  const g = resolveGst(
    { amount: p.gross, amountIncludesGst: true, gstRateBp: p.gstRateBp, supply: p.supply },
    registered,
  );
  const product = p.productId === undefined ? {} : { productId: p.productId };
  return finish(
    {
      date: p.date,
      memo: p.memo ?? `Razorpay payment ${p.paymentId}`,
      source: p.source ?? "razorpay",
      lines: [
        ...dr(C.RAZORPAY_CLEARING, p.gross - p.fee - p.feeTax),
        ...dr(C.EXP_GATEWAY_FEES, registered ? p.fee : p.fee + p.feeTax),
        ...(registered ? dr(C.INPUT_IGST, p.feeTax) : []),
        ...cr(p.revenueAccount, g.taxable, {
          ...product,
          ...(g.rateBp ? { gstRateBp: g.rateBp } : {}),
        }),
        ...outputTaxLines(g.tax, "credit", g.rateBp),
      ],
      externalRef: p.externalRef ?? `razorpay:payment:${p.paymentId}`,
    },
    p,
  );
}

export interface RazorpaySettlementParams extends CommonOptions {
  date: string;
  settlementId: string;
  amount: Paise;
  memo?: string;
}

/** Razorpay pays out to the bank: Dr bank; Cr 1100 Razorpay clearing. */
export function razorpaySettlement(p: RazorpaySettlementParams): EntryDraft {
  positive(p.amount, "amount");
  return finish(
    {
      date: p.date,
      memo: p.memo ?? `Razorpay settlement ${p.settlementId}`,
      source: p.source ?? "razorpay",
      externalRef: p.externalRef ?? `razorpay:settlement:${p.settlementId}`,
      lines: [...dr(C.BANK, p.amount), ...cr(C.RAZORPAY_CLEARING, p.amount)],
    },
    p,
  );
}

export interface RazorpayRefundParams extends CommonOptions, GstOptions {
  date: string;
  refundId: string;
  /** Amount refunded to the customer, GST included. */
  amount: Paise;
  gstRateBp?: number;
  supply?: SupplyType;
  revenueAccount: string;
  productId?: string;
  memo?: string;
}

/**
 * Reverse (part of) a sale: Dr revenue (taxable part); Dr GST output (split); Cr 1100 Razorpay
 * clearing. Razorpay does not return its fee on refunds, so the original fee is left booked.
 */
export function razorpayRefund(p: RazorpayRefundParams): EntryDraft {
  positive(p.amount, "amount");
  const g = resolveGst(
    { amount: p.amount, amountIncludesGst: true, gstRateBp: p.gstRateBp, supply: p.supply },
    p.gstRegistered ?? true,
  );
  const product = p.productId === undefined ? {} : { productId: p.productId };
  return finish(
    {
      date: p.date,
      memo: p.memo ?? `Razorpay refund ${p.refundId}`,
      source: p.source ?? "razorpay",
      externalRef: p.externalRef ?? `razorpay:refund:${p.refundId}`,
      lines: [
        ...dr(p.revenueAccount, g.taxable, {
          ...product,
          ...(g.rateBp ? { gstRateBp: g.rateBp } : {}),
        }),
        ...outputTaxLines(g.tax, "debit", g.rateBp),
        ...cr(C.RAZORPAY_CLEARING, p.amount),
      ],
    },
    p,
  );
}
