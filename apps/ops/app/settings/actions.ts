"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { formToObject } from "@/lib/schemas";
import { saveBusinessSettings, saveProduct } from "@/lib/services/admin";

export async function saveSettingsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    const raw = formToObject(formData);
    // An unticked checkbox is simply absent from the form data.
    await saveBusinessSettings(ctx, {
      ...raw,
      gstRegistered: formData.get("gstRegistered") ? "on" : "off",
    });
    return { message: "Settings saved", revalidate: ["/settings", "/finance", "/"] };
  });
}

export async function saveProductAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    await saveProduct(ctx, {
      ...formToObject(formData),
      active: formData.get("active") ? "on" : "off",
    });
    return { message: "Product saved", revalidate: ["/settings", "/finance", "/content"] };
  });
}
