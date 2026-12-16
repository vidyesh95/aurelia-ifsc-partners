"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { deleteReceipt, storeReceipt } from "@/lib/receipts";
import { formToObject } from "@/lib/schemas";
import {
  recordCapitalIn,
  recordDrawing,
  recordExpense,
  recordIncome,
  recordReimbursement,
  reverseLedgerEntry,
} from "@/lib/services/entries";
import type { ServiceCtx } from "@/lib/services/ctx";
import { saveBudgets } from "@/lib/services/admin";
import { todayIST } from "@aurelia/core";

function receiptFile(formData: FormData): File | null {
  const f = formData.get("receipt");
  return f instanceof File && f.size > 0 ? f : null;
}

/** Upload the receipt (if any), post, and remove the upload when posting fails. */
async function postWithReceipt(
  ctx: ServiceCtx,
  formData: FormData,
  post: (
    ctx: ServiceCtx,
    raw: Record<string, string>,
    receiptKey: string | null,
  ) => Promise<{ created: boolean }>,
): Promise<{ message: string }> {
  const raw = formToObject(formData);
  const file = receiptFile(formData);
  let key: string | null = null;
  try {
    if (file) key = await storeReceipt(file, raw.date ?? todayIST());
    const result = await post(ctx, raw, key);
    if (!result.created && key) await deleteReceipt(key);
    return {
      message: result.created ? "Entry recorded" : "That entry already exists; nothing was added",
    };
  } catch (error) {
    if (key) await deleteReceipt(key);
    throw error;
  }
}

export async function addExpenseAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => ({
    ...(await postWithReceipt(ctx, formData, (c, raw, receiptKey) =>
      recordExpense(c, raw, { receiptKey }),
    )),
    revalidate: ["/finance", "/"],
  }));
}

export async function addIncomeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => ({
    ...(await postWithReceipt(ctx, formData, (c, raw, receiptKey) =>
      recordIncome(c, raw, { receiptKey }),
    )),
    revalidate: ["/finance", "/"],
  }));
}

export async function capitalInAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    await recordCapitalIn(ctx, formToObject(formData));
    return { message: "Capital recorded", revalidate: ["/finance", "/team", "/"] };
  });
}

export async function drawingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    await recordDrawing(ctx, formToObject(formData));
    return { message: "Drawing recorded", revalidate: ["/finance", "/team", "/"] };
  });
}

export async function reimburseAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    await recordReimbursement(ctx, formToObject(formData));
    return { message: "Reimbursement recorded", revalidate: ["/finance", "/team", "/"] };
  });
}

export async function reverseEntryAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    await reverseLedgerEntry(ctx, formToObject(formData));
    return { message: "Entry reversed", revalidate: ["/finance", "/"] };
  });
}

export async function saveBudgetsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    const raw = formToObject(formData);
    const { fy, ...cells } = raw;
    if (!fy) return { message: "Nothing to save" };
    const n = await saveBudgets(ctx, fy, cells);
    return {
      message: `${n} budget ${n === 1 ? "line" : "lines"} saved`,
      revalidate: ["/finance", "/settings"],
    };
  });
}
