"use server";

import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/lib/action-runner";
import { generateInsightsNow } from "@/lib/jobs";
import { assertRole, MIN_ROLE } from "@/lib/permissions";
import { formToObject } from "@/lib/schemas";
import { actorIdOf } from "@/lib/services/ctx";
import { convertIdeaToTask, saveIdea, setIdeaStatus, triageInsight } from "@/lib/services/admin";
import { ServiceError } from "@/lib/errors";

const IDEA_STATUSES = ["suggested", "backlog", "testing", "won", "lost", "dropped"] as const;

export async function triageInsightAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    await triageInsight(ctx, formToObject(formData));
    return { revalidate: ["/insights", "/"] };
  });
}

export async function saveIdeaAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    const { ideaId, ...raw } = formToObject(formData);
    await saveIdea(ctx, raw, ideaId);
    return { message: ideaId ? "Idea updated" : "Idea added", revalidate: ["/insights"] };
  });
}

export async function ideaStatusAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    const raw = formToObject(formData);
    const status = (IDEA_STATUSES as readonly string[]).includes(raw.status ?? "")
      ? (raw.status as (typeof IDEA_STATUSES)[number])
      : null;
    if (!raw.ideaId || !status) throw new ServiceError(400, "Choose a valid status");
    await setIdeaStatus(ctx, raw.ideaId, status);
    return { revalidate: ["/insights"] };
  });
}

export async function convertIdeaAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("member", async (ctx) => {
    const ideaId = String(formData.get("ideaId") ?? "");
    if (!ideaId) throw new ServiceError(400, "Missing idea");
    await convertIdeaToTask(ctx, ideaId);
    return { message: "Task created", revalidate: ["/insights", "/work"] };
  });
}

export async function generateInsightsAction(_prev: ActionState): Promise<ActionState> {
  return runAction("partner", async (ctx) => {
    assertRole(ctx.viewer.role, MIN_ROLE.generate);
    const r = await generateInsightsNow(actorIdOf(ctx.viewer));
    return {
      message: `Added ${r.insights} insights and ${r.ideas} ideas${r.insights + r.ideas === 0 ? " (nothing new, or the AI model did not answer)" : ""}.`,
      revalidate: ["/insights", "/"],
    };
  });
}
