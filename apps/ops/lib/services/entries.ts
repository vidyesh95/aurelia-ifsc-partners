/**
 * Ledger writes shared by server actions and the JSON API. Each function authorizes against
 * `ctx.viewer.role` itself (defence in depth: callers also run `requireMember`).
 */
import {
  capitalIn,
  drawing,
  expense,
  income,
  reimburse,
  todayIST,
  type PaidBy,
} from "@aurelia/core";
import { getSettings, postEntry, reverseEntry, schema } from "@aurelia/db";
import { eq } from "drizzle-orm";
import { fieldError, ServiceError } from "../errors";
import { assertRole, MIN_ROLE } from "../permissions";
import {
  capitalInSchema,
  drawingSchema,
  entryExternalRef,
  expenseSchema,
  incomeSchema,
  reimburseSchema,
  reverseSchema,
  rupeesToPaise,
  type CapitalInInput,
  type DrawingInput,
  type ExpenseInput,
  type IncomeInput,
  type ReimburseInput,
  type ReverseInput,
} from "../schemas";
import {
  actorIdOf,
  activeAccountDefs,
  requireAccount,
  resolveMemberRef,
  type ServiceCtx,
} from "./ctx";

export interface PostResult {
  entryId: string;
  /** False when an entry with the same externalRef already existed (nothing written). */
  created: boolean;
}

export interface PostOptions {
  /** R2 key already stored for this entry's receipt. */
  receiptKey?: string | null;
}

export async function recordExpense(
  ctx: ServiceCtx,
  raw: unknown,
  opts: PostOptions = {},
): Promise<PostResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: ExpenseInput = expenseSchema.parse(raw);
  const [settings, accounts] = await Promise.all([getSettings(ctx.db), activeAccountDefs(ctx.db)]);
  requireAccount(accounts, input.expenseAccount, ["expense"], "expenseAccount");

  const amount = rupeesToPaise(input.amountRupees, "amountRupees");
  let paidBy: PaidBy = { kind: "business" };
  if (input.paidBy !== "business") {
    paidBy = {
      kind: "member",
      memberId: await resolveMemberRef(ctx.db, input.paidBy, "paidBy"),
    };
  }

  const registered = settings.gstRegistered;
  const draft = expense({
    date: input.date ?? todayIST(),
    memo: input.memo,
    amount,
    amountIncludesGst: registered ? (input.amountIncludesGst ?? false) : false,
    gstRegistered: registered,
    ...(registered ? { gstRateBp: input.gstRateBp ?? 0, supply: input.supply ?? "intra" } : {}),
    claimInputCredit: registered ? (input.claimInputCredit ?? true) : false,
    expenseAccount: input.expenseAccount,
    paidBy,
    ...(input.productId ? { productId: input.productId } : {}),
    ...refOf(input),
    accounts,
  });
  const result = await postEntry(ctx.db, draft, {
    actorId: actorIdOf(ctx.viewer),
    receiptKey: opts.receiptKey ?? null,
  });
  return { entryId: result.id, created: result.created };
}

export async function recordIncome(
  ctx: ServiceCtx,
  raw: unknown,
  opts: PostOptions = {},
): Promise<PostResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: IncomeInput = incomeSchema.parse(raw);
  const [settings, accounts] = await Promise.all([getSettings(ctx.db), activeAccountDefs(ctx.db)]);
  requireAccount(accounts, input.revenueAccount, ["income"], "revenueAccount");
  const amount = rupeesToPaise(input.amountRupees, "amountRupees");

  const registered = settings.gstRegistered;
  const draft = income({
    date: input.date ?? todayIST(),
    memo: input.memo,
    amount,
    amountIncludesGst: registered ? (input.amountIncludesGst ?? false) : false,
    gstRegistered: registered,
    ...(registered ? { gstRateBp: input.gstRateBp ?? 0, supply: input.supply ?? "intra" } : {}),
    revenueAccount: input.revenueAccount,
    ...(input.productId ? { productId: input.productId } : {}),
    ...refOf(input),
    accounts,
  });
  const result = await postEntry(ctx.db, draft, {
    actorId: actorIdOf(ctx.viewer),
    receiptKey: opts.receiptKey ?? null,
  });
  return { entryId: result.id, created: result.created };
}

/** `{ externalRef }` when the input carries one (explicit, or derived from the form nonce). */
function refOf(input: { externalRef?: string | undefined; nonce?: string | undefined }): {
  externalRef?: string;
} {
  const externalRef = entryExternalRef(input);
  return externalRef ? { externalRef } : {};
}

/** Member id or email from the input; `memberEmail` must really be an email. */
function memberRefOf(input: {
  memberId?: string | undefined;
  memberEmail?: string | undefined;
}): string {
  if (input.memberEmail !== undefined) {
    if (!input.memberEmail.includes("@"))
      throw fieldError("memberEmail", "Enter the member's email");
    return input.memberEmail.trim().toLowerCase();
  }
  return input.memberId!;
}

export async function recordCapitalIn(ctx: ServiceCtx, raw: unknown): Promise<PostResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: CapitalInInput = capitalInSchema.parse(raw);
  const accounts = await activeAccountDefs(ctx.db);
  if (input.depositAccount) {
    requireAccount(accounts, input.depositAccount, ["asset"], "depositAccount");
  }
  const memberId = await resolveMemberRef(ctx.db, memberRefOf(input), "memberId");
  const draft = capitalIn({
    date: input.date ?? todayIST(),
    memberId,
    amount: rupeesToPaise(input.amountRupees, "amountRupees"),
    ...(input.memo ? { memo: input.memo } : {}),
    ...(input.depositAccount ? { depositAccount: input.depositAccount } : {}),
    ...refOf(input),
    accounts,
  });
  const result = await postEntry(ctx.db, draft, { actorId: actorIdOf(ctx.viewer) });
  return { entryId: result.id, created: result.created };
}

/** A partner takes money out of the business: Dr 3100 Partner drawings (member), Cr bank. */
export async function recordDrawing(ctx: ServiceCtx, raw: unknown): Promise<PostResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: DrawingInput = drawingSchema.parse(raw);
  const accounts = await activeAccountDefs(ctx.db);
  if (input.fromAccount) requireAccount(accounts, input.fromAccount, ["asset"], "fromAccount");
  const memberId = await resolveMemberRef(ctx.db, memberRefOf(input), "memberId");
  const draft = drawing({
    date: input.date ?? todayIST(),
    memberId,
    amount: rupeesToPaise(input.amountRupees, "amountRupees"),
    ...(input.memo ? { memo: input.memo } : {}),
    ...(input.fromAccount ? { fromAccount: input.fromAccount } : {}),
    ...refOf(input),
    accounts,
  });
  const result = await postEntry(ctx.db, draft, { actorId: actorIdOf(ctx.viewer) });
  return { entryId: result.id, created: result.created };
}

export async function recordReimbursement(ctx: ServiceCtx, raw: unknown): Promise<PostResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: ReimburseInput = reimburseSchema.parse(raw);
  const accounts = await activeAccountDefs(ctx.db);
  if (input.fromAccount) requireAccount(accounts, input.fromAccount, ["asset"], "fromAccount");
  const memberId = await resolveMemberRef(ctx.db, memberRefOf(input), "memberId");
  const draft = reimburse({
    date: input.date ?? todayIST(),
    memberId,
    amount: rupeesToPaise(input.amountRupees, "amountRupees"),
    ...(input.memo ? { memo: input.memo } : {}),
    ...(input.fromAccount ? { fromAccount: input.fromAccount } : {}),
    ...refOf(input),
    accounts,
  });
  const result = await postEntry(ctx.db, draft, { actorId: actorIdOf(ctx.viewer) });
  return { entryId: result.id, created: result.created };
}

/**
 * Reverse an entry. The reversing entry is dated today by default; "original" re-uses the date
 * of the entry being reversed (so a correction lands in the same period). Reversing into a GST
 * period that is already filed should use today, which the UI says.
 */
export async function reverseLedgerEntry(ctx: ServiceCtx, raw: unknown): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const input: ReverseInput = reverseSchema.parse(raw);
  if (input.date && input.date > todayIST()) throw fieldError("date", "Pick today or earlier");
  let date = input.date ?? todayIST();
  if (!input.date && input.dateChoice === "original") {
    const original = await ctx.db
      .select({ date: schema.journalEntries.date })
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.id, input.entryId))
      .get();
    if (!original) throw new ServiceError(404, "That entry no longer exists");
    date = original.date;
  }
  return reverseEntry(ctx.db, input.entryId, {
    date,
    ...(input.memo ? { memo: input.memo } : {}),
    actorId: actorIdOf(ctx.viewer),
  });
}
