"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { ServiceError } from "@/lib/errors";
import { formToObject } from "@/lib/schemas";
import { saveMember, saveProfitShares } from "@/lib/services/admin";

export async function saveMemberAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("owner", async (ctx) => {
    await saveMember(ctx, formToObject(formData));
    return { message: "Member saved", revalidate: ["/team", "/settings", "/contributions"] };
  });
}

/** Fields are `share_<memberId>` in percent (up to two decimals). All-or-nothing, must total 100. */
export async function saveProfitSharesAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("owner", async (ctx) => {
    const shares: Array<{ memberId: string; profitShareBp: number }> = [];
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("share_") || typeof value !== "string") continue;
      const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim() || "0");
      if (!m)
        throw new ServiceError(400, `"${value}" is not a valid percentage`, {
          [key]: ["Use a number like 50 or 33.33"],
        });
      shares.push({
        memberId: key.slice("share_".length),
        profitShareBp: Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0),
      });
    }
    const total = shares.reduce((a, s) => a + s.profitShareBp, 0);
    if (total !== 10_000) {
      throw new ServiceError(
        400,
        `Profit shares add up to ${(total / 100).toFixed(2)}%. They must total exactly 100%.`,
      );
    }
    await saveProfitShares(ctx, shares);
    return { message: "Profit shares saved", revalidate: ["/team", "/contributions"] };
  });
}
