/** Settings, products, budgets, members, content, ideas and insight triage. */
import { fyMonths } from "@aurelia/core";
import {
  createContent,
  getContent,
  getInsight,
  isTeamVisibleInsight,
  createIdea,
  createMember,
  createProduct,
  createTask,
  getProduct,
  schema,
  setInsightStatus,
  setProfitShares,
  setSettings,
  updateContent,
  updateIdea,
  updateMember,
  updateProduct,
  upsertBudgets,
} from "@aurelia/db";
import { eq } from "drizzle-orm";
import { ServiceError, fieldError } from "../errors";
import { hasRole } from "../auth-core";
import { assertRole, canEditContent, MIN_ROLE, reassignedContentFields } from "../permissions";
import {
  businessSettingsSchema,
  contentSchema,
  ideaSchema,
  insightStatusSchema,
  memberSchema,
  productSchema,
  rupeesToPaise,
} from "../schemas";
import { actorIdOf, requireRealMemberId, type ServiceCtx } from "./ctx";

// -- settings ---------------------------------------------------------------------------------

export async function saveBusinessSettings(ctx: ServiceCtx, raw: unknown): Promise<void> {
  assertRole(ctx.viewer.role, MIN_ROLE.settings);
  const s = businessSettingsSchema.parse(raw);
  if (s.gstRegistered && !s.gstin)
    throw fieldError("gstin", "Enter the GSTIN when GST registered is on");
  // One validated, atomic write: either every setting is saved or none is.
  await setSettings(
    ctx.db,
    {
      businessName: s.businessName,
      gstRegistered: s.gstRegistered,
      gstin: s.gstin ? s.gstin.toUpperCase() : null,
      homeStateCode: s.homeStateCode ?? null,
      gstFiling: s.gstFiling,
    },
    { actorId: actorIdOf(ctx.viewer) },
  );
}

// -- products ---------------------------------------------------------------------------------

export async function saveProduct(ctx: ServiceCtx, raw: unknown): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.settings);
  const p = productSchema.parse(raw);
  const pricePaise = p.priceRupees
    ? rupeesToPaise(p.priceRupees, "priceRupees", { allowZero: true })
    : null;
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const fields = { kind: p.kind, name: p.name, pricePaise, active: p.active };
  if (p.productId) {
    if (!(await getProduct(ctx.db, p.productId))) {
      throw new ServiceError(404, "That product no longer exists");
    }
    await updateProduct(ctx.db, p.productId, fields, actor);
    return { id: p.productId };
  }
  return createProduct(ctx.db, fields, actor);
}

// -- budgets ----------------------------------------------------------------------------------

/** Cells arrive as `b|<yyyy-mm>|<account code>` -> rupees text. Blank cells are left alone. */
export async function saveBudgets(
  ctx: ServiceCtx,
  fy: string,
  cells: Record<string, string>,
): Promise<number> {
  assertRole(ctx.viewer.role, MIN_ROLE.settings);
  const months = new Set(fyMonths(fy));
  const rows: Array<{ month: string; accountCode: string; amountPaise: number }> = [];
  for (const [key, value] of Object.entries(cells)) {
    const [tag, month, code] = key.split("|");
    if (tag !== "b" || !month || !code || value.trim() === "") continue;
    if (!months.has(month)) throw new ServiceError(400, `${month} is not in FY ${fy}`);
    rows.push({
      month,
      accountCode: code,
      amountPaise: rupeesToPaise(value, key, { allowZero: true }),
    });
  }
  // Every cell is validated above; one account lookup plus one atomic batch writes them all.
  const { count } = await upsertBudgets(ctx.db, rows, { actorId: actorIdOf(ctx.viewer) });
  return count;
}

// -- members ----------------------------------------------------------------------------------

export async function saveMember(ctx: ServiceCtx, raw: unknown): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.members);
  const m = memberSchema.parse(raw);
  const actor = { actorId: actorIdOf(ctx.viewer), allowPartialShares: true };
  const base = {
    name: m.name,
    email: m.email,
    role: m.role,
    type: m.type,
    joinedOn: m.joinedOn ?? null,
    active: m.active,
  };
  if (m.memberId) {
    // Guard: an owner cannot remove their own owner access or deactivate themselves.
    if (m.memberId === ctx.viewer.id && (m.role !== "owner" || !m.active)) {
      throw new ServiceError(400, "You cannot remove your own owner access or deactivate yourself");
    }
    await updateMember(ctx.db, m.memberId, base, actor);
    return { id: m.memberId };
  }
  return createMember(ctx.db, { ...base, profitShareBp: 0 }, actor);
}

/** `shares` maps member id to basis points. All-or-nothing; total must be exactly 10000. */
export async function saveProfitShares(
  ctx: ServiceCtx,
  shares: Array<{ memberId: string; profitShareBp: number }>,
): Promise<void> {
  assertRole(ctx.viewer.role, MIN_ROLE.members);
  await setProfitShares(ctx.db, shares, { actorId: actorIdOf(ctx.viewer) });
}

// -- content ----------------------------------------------------------------------------------

export async function saveContent(
  ctx: ServiceCtx,
  raw: unknown,
  contentId?: string,
): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const c = contentSchema.parse(raw);
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const fields = {
    kind: c.kind,
    platform: c.platform,
    title: c.title,
    status: c.status,
    productId: c.productId ?? null,
    youtubeId: c.youtubeId ?? null,
    url: c.url ?? null,
    creatorId: c.creatorId ?? null,
    editorId: c.editorId ?? null,
    publishedAt: c.publishedAt ?? null,
  };
  const privileged = hasRole(ctx.viewer.role, "partner");
  if (contentId) {
    const current = await getContent(ctx.db, contentId);
    if (!current) throw new ServiceError(404, "That content no longer exists");
    if (!canEditContent(ctx.viewer, current)) {
      throw new ServiceError(
        403,
        "You can only change content where you are the creator or editor",
      );
    }
    if (!privileged) {
      const changed = reassignedContentFields(current, fields);
      if (changed.length > 0) {
        throw new ServiceError(
          403,
          "Only partners can change the creator, editor or product of content",
          Object.fromEntries(changed.map((k) => [k, ["Only partners can change this"]])),
        );
      }
    }
    await updateContent(ctx.db, contentId, fields, actor);
    return { id: contentId };
  }
  if (!privileged) {
    // A member adds content under their own name only, so they can edit it afterwards.
    for (const k of ["creatorId", "editorId"] as const) {
      if (fields[k] !== null && fields[k] !== ctx.viewer.id) {
        throw fieldError(k, "You can only add content as yourself");
      }
    }
    if (fields.creatorId === null && fields.editorId === null) {
      fields.creatorId = requireRealMemberId(ctx.viewer);
    }
  }
  return createContent(ctx.db, fields, actor);
}

// -- ideas and insights -----------------------------------------------------------------------

export async function saveIdea(
  ctx: ServiceCtx,
  raw: unknown,
  ideaId?: string,
): Promise<{ id: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const i = ideaSchema.parse(raw);
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const expected = i.expectedValueRupees
    ? rupeesToPaise(i.expectedValueRupees, "expectedValueRupees", { allowZero: true })
    : null;
  const fields = {
    title: i.title,
    description: i.description ?? null,
    category: i.category,
    impact: i.impact,
    confidence: i.confidence,
    ease: i.ease,
    expectedValuePaise: expected,
    result: i.result ?? null,
    ...(i.status ? { status: i.status } : {}),
  };
  if (ideaId) {
    await updateIdea(ctx.db, ideaId, fields, actor);
    return { id: ideaId };
  }
  return createIdea(ctx.db, fields, actor);
}

export async function setIdeaStatus(
  ctx: ServiceCtx,
  ideaId: string,
  status: "suggested" | "backlog" | "testing" | "won" | "lost" | "dropped",
): Promise<void> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  await updateIdea(ctx.db, ideaId, { status }, { actorId: actorIdOf(ctx.viewer) });
}

/** Turn an idea into a task assigned to the viewer, linking it and moving the idea to testing. */
export async function convertIdeaToTask(
  ctx: ServiceCtx,
  ideaId: string,
): Promise<{ taskId: string }> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const idea = await ctx.db.select().from(schema.ideas).where(eq(schema.ideas.id, ideaId)).get();
  if (!idea) throw new ServiceError(404, "That idea no longer exists");
  if (idea.taskId) throw new ServiceError(409, "This idea already has a task");
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const impactByCategory = {
    revenue: "revenue",
    cost: "cost",
    product: "growth",
    marketing: "growth",
    ops: "ops",
  } as const;
  const { id: taskId } = await createTask(
    ctx.db,
    {
      title: `Try: ${idea.title}`,
      description: idea.description,
      assigneeId: actor.actorId,
      impact: impactByCategory[idea.category],
    },
    actor,
  );
  await updateIdea(
    ctx.db,
    ideaId,
    {
      taskId,
      ...(idea.status === "suggested" || idea.status === "backlog"
        ? { status: "testing" as const }
        : {}),
    },
    actor,
  );
  return { taskId };
}

export async function triageInsight(ctx: ServiceCtx, raw: unknown): Promise<void> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const { insightId, status } = insightStatusSchema.parse(raw);
  if (!hasRole(ctx.viewer.role, "partner")) {
    // Partner-only insights quote finance figures, so below partner they do not exist.
    const insight = await getInsight(ctx.db, insightId);
    if (!insight || !isTeamVisibleInsight(insight)) {
      throw new ServiceError(
        insight ? 403 : 404,
        insight ? "Only partners can triage this insight" : "That insight no longer exists",
      );
    }
  }
  await setInsightStatus(ctx.db, insightId, status, { actorId: actorIdOf(ctx.viewer) });
}
