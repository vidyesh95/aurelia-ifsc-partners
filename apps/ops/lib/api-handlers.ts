/**
 * Logic behind each JSON endpoint, as plain functions of `(ctx, input)`. Route files call these
 * through `route()` (which authenticates first); tests call them directly with a test D1.
 * Each handler re-checks the role (defence in depth).
 */
import { fyOf, todayIST } from "@aurelia/core";
import {
  listAccounts,
  listMembers,
  listTasks,
  loadDigestPayload,
  schema,
  upsertInsights,
  createIdea,
} from "@aurelia/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ServiceError, zodFieldErrors } from "./errors";
import { isFyLabel } from "./format";
import { assertRole, MIN_ROLE } from "./permissions";
import { rupeesToPaise } from "./schemas";
import type { ServiceCtx } from "./services/ctx";
import { actorIdOf } from "./services/ctx";
import { recordCapitalIn, recordDrawing, recordExpense, recordIncome } from "./services/entries";
import { buildImportPlan, commitImport, IMPORT_SLICE } from "./services/imports";
import { kpiReport, pnlReport } from "./services/reports";
import { recordWorkLogApi } from "./services/work";

export interface HandlerResult {
  status: number;
  body: unknown;
}

const ok = (body: unknown, status = 200): HandlerResult => ({ status, body });

export function getMe(ctx: ServiceCtx): HandlerResult {
  assertRole(ctx.viewer.role, "viewer");
  const { id, name, email, role } = ctx.viewer;
  return ok({ id, name, email, role });
}

export async function getAccounts(ctx: ServiceCtx): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, "viewer");
  const rows = await listAccounts(ctx.db);
  return ok(rows.map((a) => ({ code: a.code, name: a.name, type: a.type, group: a.groupName })));
}

export async function getMembers(ctx: ServiceCtx): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, "viewer");
  const rows = await listMembers(ctx.db);
  // Emails are personal data: only the owner (who manages members) gets them.
  const isOwner = ctx.viewer.role === "owner";
  return ok(
    rows.map((m) => ({
      id: m.id,
      name: m.name,
      ...(isOwner ? { email: m.email } : {}),
      role: m.role,
      type: m.type,
    })),
  );
}

export async function getPnl(ctx: ServiceCtx, fyParam: string | null): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const fy = fyParam ?? fyOf(todayIST());
  if (!isFyLabel(fy))
    throw new ServiceError(400, 'fy must look like "2026-27"', { fy: ["Invalid FY"] });
  const r = await pnlReport(ctx.db, fy);
  return ok({ fy: r.fy, months: r.months, totals: r.totals, byAccount: r.byAccount });
}

export async function getKpis(ctx: ServiceCtx): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  return ok(await kpiReport(ctx.db, todayIST()));
}

export async function getDigest(ctx: ServiceCtx): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const asOf = todayIST();
  return ok({ asOf, payload: await loadDigestPayload(ctx.db, asOf) });
}

const tasksQuery = z.object({
  status: z.enum(["open", "all"]).default("open"),
  assignee: z.enum(["me", "all"]).default("all"),
});

export async function getTasks(ctx: ServiceCtx, params: URLSearchParams): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.work);
  const parsed = tasksQuery.safeParse({
    ...(params.get("status") ? { status: params.get("status") } : {}),
    ...(params.get("assignee") ? { assignee: params.get("assignee") } : {}),
  });
  if (!parsed.success) {
    throw new ServiceError(400, "Invalid query", zodFieldErrors(parsed.error));
  }
  const q = parsed.data;
  const rows = await listTasks(ctx.db, {
    ...(q.status === "open" ? { open: true } : {}),
    ...(q.assignee === "me" ? { assigneeId: ctx.viewer.id } : {}),
    limit: 200,
  });
  return ok(
    rows.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      impact: t.impact,
      dueOn: t.dueOn,
      assigneeId: t.assigneeId,
    })),
  );
}

export async function postExpense(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  const r = await recordExpense(ctx, body);
  return ok(r, r.created ? 201 : 200);
}

export async function postIncome(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  const r = await recordIncome(ctx, body);
  return ok(r, r.created ? 201 : 200);
}

/** `POST /api/entries/capital`: `{ date?, memberEmail, amountRupees, memo?, depositAccount?, externalRef? }`. */
export async function postCapital(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  const r = await recordCapitalIn(ctx, body);
  return ok(r, r.created ? 201 : 200);
}

/** `POST /api/entries/drawing`: `{ date?, memberEmail, amountRupees, memo?, fromAccount?, externalRef? }`. */
export async function postDrawing(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  const r = await recordDrawing(ctx, body);
  return ok(r, r.created ? 201 : 200);
}

export async function postWorkLog(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  return ok(await recordWorkLogApi(ctx, body), 201);
}

export interface ImportQuery {
  dryRun: boolean;
  offset: number;
  limit: number;
}

/**
 * `?dryRun=1` previews without writing (that is the only spelling; any other value is rejected
 * so a typo can never turn a preview into a real import). A real import commits one slice,
 * `?offset=N&limit=M` (limit 1..IMPORT_SLICE); the response's `next` is the offset to send next,
 * or null when the file is done.
 */
export function parseImportQuery(params: URLSearchParams): ImportQuery {
  const bad = (field: string, message: string): never => {
    throw new ServiceError(400, message, { [field]: [message] });
  };
  const dry = params.get("dryRun");
  if (dry !== null && dry !== "1") bad("dryRun", "dryRun must be 1 (or omitted)");
  const int = (field: string, fallback: number, min: number, max: number): number => {
    const raw = params.get(field);
    if (raw === null) return fallback;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < min || n > max) {
      return bad(field, `${field} must be a whole number from ${min} to ${max}`);
    }
    return n;
  };
  return {
    dryRun: dry === "1",
    offset: int("offset", 0, 0, 1_000_000),
    limit: int("limit", IMPORT_SLICE, 1, IMPORT_SLICE),
  };
}

export async function postRazorpayImport(
  ctx: ServiceCtx,
  csv: string,
  query: ImportQuery,
): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  if (csv.trim() === "") throw new ServiceError(400, "Send the settlement CSV as the request body");
  if (query.dryRun) {
    const plan = await buildImportPlan(ctx, "razorpay", csv);
    return ok({
      rows: plan.counts.rows,
      toCreate: plan.counts.toCreate,
      duplicates: plan.counts.duplicates,
      created: 0,
      problems: plan.problems,
    });
  }
  const r = await commitImport(ctx, "razorpay", csv, {
    window: { offset: query.offset, limit: query.limit },
  });
  const end = query.offset + query.limit;
  return ok({
    rows: r.rows,
    // This slice only: rows to create / already imported / created.
    toCreate: r.created,
    duplicates: r.duplicates,
    created: r.created,
    problems: r.problems,
    offset: query.offset,
    next: end < r.rows ? end : null,
  });
}

// -- ideas and insights from the CLI (`/insights` command) -----------------------------------

const apiIdeaSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(""),
  category: z.enum(["revenue", "cost", "product", "marketing", "ops"]),
  impact: z.number().int().min(1).max(10),
  confidence: z.number().int().min(1).max(10),
  ease: z.number().int().min(1).max(10),
  expectedMonthlyRupees: z.string().trim().min(1).optional(),
  source: z.enum(["human", "ai"]).default("human"),
});

export async function postIdea(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const i = apiIdeaSchema.parse(body);
  const expected = i.expectedMonthlyRupees
    ? rupeesToPaise(i.expectedMonthlyRupees, "expectedMonthlyRupees", { allowZero: true })
    : null;
  const { id } = await createIdea(
    ctx.db,
    {
      title: i.title,
      description: i.description || null,
      category: i.category,
      impact: i.impact,
      confidence: i.confidence,
      ease: i.ease,
      source: i.source,
      expectedValuePaise: expected,
      status: "suggested",
    },
    { actorId: actorIdOf(ctx.viewer) },
  );
  // createIdea falls back to the actor as proposer; AI ideas have no human proposer.
  if (i.source === "ai") {
    await ctx.db.update(schema.ideas).set({ proposerId: null }).where(eq(schema.ideas.id, id));
  }
  return ok({ id }, 201);
}

const apiInsightSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  severity: z.enum(["info", "warn", "critical"]),
});

export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "insight"
  );
}

export async function postInsight(ctx: ServiceCtx, body: unknown): Promise<HandlerResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const i = apiInsightSchema.parse(body);
  const created = await upsertInsights(
    ctx.db,
    [
      {
        severity: i.severity,
        title: i.title,
        body: i.body,
        metrics: {},
        dedupeKey: `claude:${todayIST()}:${slug(i.title)}`,
      },
    ],
    "ai",
    { actorId: actorIdOf(ctx.viewer) },
  );
  // `created` is a count: 0 means an insight with the same dedupe key already exists.
  return ok({ created }, created > 0 ? 201 : 200);
}
