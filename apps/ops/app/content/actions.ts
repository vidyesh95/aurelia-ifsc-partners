"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { formToObject } from "@/lib/schemas";
import { saveContent } from "@/lib/services/admin";

export async function saveContentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    const { contentId, ...raw } = formToObject(formData);
    await saveContent(ctx, raw, contentId);
    return { message: contentId ? "Content updated" : "Content added", revalidate: ["/content"] };
  });
}
