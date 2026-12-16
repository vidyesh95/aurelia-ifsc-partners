"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { formToObject } from "@/lib/schemas";
import { changeTaskStatus, recordWorkLogForm, saveTask } from "@/lib/services/work";

export async function saveTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    const { taskId, ...raw } = formToObject(formData);
    await saveTask(ctx, raw, taskId);
    return { message: taskId ? "Task updated" : "Task created", revalidate: ["/work", "/"] };
  });
}

export async function changeTaskStatusAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    await changeTaskStatus(ctx, formToObject(formData));
    return { revalidate: ["/work", "/"] };
  });
}

export async function logWorkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    await recordWorkLogForm(ctx, formToObject(formData));
    return { message: "Hours logged", revalidate: ["/work", "/team"] };
  });
}
