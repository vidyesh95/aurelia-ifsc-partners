/**
 * Runs a server action body: authenticate FIRST (server actions are public POST endpoints),
 * build the service context, map any failure to form state. Never throws to the client.
 */
import { revalidatePath } from "next/cache";
import type { ActionState } from "./action-state";
import { requireMember, type Role } from "./auth";
import { getDb } from "./db";
import { toErrorResult } from "./errors";
import type { ServiceCtx } from "./services/ctx";

export interface ActionOutcome {
  message?: string;
  data?: unknown;
  /** Paths to revalidate after success. */
  revalidate?: string[];
}

export async function runAction(
  minRole: Role,
  body: (ctx: ServiceCtx) => Promise<ActionOutcome | void>,
): Promise<ActionState> {
  try {
    const viewer = await requireMember(minRole);
    const outcome = (await body({ db: getDb(), viewer })) ?? {};
    for (const path of outcome.revalidate ?? []) revalidatePath(path);
    return {
      ok: true,
      ...(outcome.message ? { message: outcome.message } : {}),
      ...(outcome.data !== undefined ? { data: outcome.data } : {}),
      nonce: Date.now(),
    };
  } catch (error) {
    const r = toErrorResult(error);
    return {
      ok: false,
      error: r.status === 403 ? "You do not have permission to do that." : r.error,
      ...(r.fieldErrors ? { fieldErrors: r.fieldErrors } : {}),
      nonce: Date.now(),
    };
  }
}
