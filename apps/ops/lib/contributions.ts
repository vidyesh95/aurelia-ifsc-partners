/**
 * Work-only contributions for viewers below partner, plus redaction helpers.
 *
 * `loadContributions` in @aurelia/db also runs the journal queries (capital, reimbursements,
 * revenue by product) which exist only to fill finance columns. Members must not see those
 * figures, so below partner we skip the journal entirely: hours, tasks done and content counts
 * come from four small queries and the finance fields are returned as null.
 */
import {
  memberContributions,
  todayIST,
  type ContributionContent,
  type ContributionTask,
  type DateRange,
  type MemberContribution,
  type ScoreWeights,
} from "@aurelia/core";
import { schema, type Db } from "@aurelia/db";
import { addDays } from "@aurelia/core";
import { and, eq, gte, isNotNull, lt, lte, sql } from "drizzle-orm";

/** Finance fields that only partners and owners may see. */
export const FINANCE_CONTRIBUTION_FIELDS = [
  "revenueAttributed",
  "capitalIn",
  "expensesPaidPersonally",
  "reimbursableOutstanding",
  "profitShareBp",
] as const;

export type ContributionRow = Omit<
  MemberContribution,
  (typeof FINANCE_CONTRIBUTION_FIELDS)[number]
> & {
  revenueAttributed: number | null;
  capitalIn: number | null;
  expensesPaidPersonally: number | null;
  reimbursableOutstanding: number | null;
  profitShareBp: number | null;
};

/** Null out every finance field; work dimensions are kept. */
export function redactContribution(c: MemberContribution): ContributionRow {
  return {
    ...c,
    revenueAttributed: null,
    capitalIn: null,
    expensesPaidPersonally: null,
    reimbursableOutstanding: null,
    profitShareBp: null,
  };
}

/** UTC timestamp of 00:00 IST on `date` (same format as stored `completed_at`). */
function istStartUtc(date: string): string {
  return new Date(`${date}T00:00:00+05:30`).toISOString();
}

function istDate(value: string): string {
  if (value.length === 10) return value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value.slice(0, 10) : todayIST(new Date(ms));
}

/** Hours, tasks done and content counts per active member. No journal queries. */
export async function loadWorkContributions(
  db: Db,
  range: DateRange,
  weights?: Omit<ScoreWeights, "revenueAttributed">,
): Promise<ContributionRow[]> {
  const { members, workLogs, tasks, content } = schema;
  const startUtc = istStartUtc(range.start);
  const endUtc = istStartUtc(addDays(range.end, 1));
  const [memberRows, logRows, doneRows, contentRows] = await Promise.all([
    db.select({ id: members.id, name: members.name }).from(members).where(eq(members.active, true)),
    db
      .select({ memberId: workLogs.memberId, minutes: sql<number>`sum(${workLogs.minutes})` })
      .from(workLogs)
      .where(and(gte(workLogs.date, range.start), lte(workLogs.date, range.end)))
      .groupBy(workLogs.memberId),
    db
      .select({
        id: tasks.id,
        assigneeId: tasks.assigneeId,
        impact: tasks.impact,
        completedAt: tasks.completedAt,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.status, "done"),
          isNotNull(tasks.assigneeId),
          gte(tasks.completedAt, startUtc),
          lt(tasks.completedAt, endUtc),
        ),
      ),
    db
      .select({
        id: content.id,
        kind: content.kind,
        publishedAt: content.publishedAt,
        creatorId: content.creatorId,
        editorId: content.editorId,
      })
      .from(content)
      .where(isNotNull(content.publishedAt)),
  ]);

  const coreTasks: ContributionTask[] = doneRows.map((t) => ({
    id: t.id,
    assigneeId: t.assigneeId!,
    status: "done",
    impact: t.impact,
    completedAt: t.completedAt ? istDate(t.completedAt) : null,
  }));
  const coreContent: ContributionContent[] = contentRows.map((c) => ({
    id: c.id,
    kind: c.kind,
    publishedAt: istDate(c.publishedAt!),
    creatorId: c.creatorId,
    editorId: c.editorId,
  }));

  return memberContributions({
    members: memberRows.map((m) => ({ ...m, profitShareBp: 0 })),
    workLogs: logRows.map((w) => ({
      memberId: w.memberId,
      date: range.start,
      minutes: Number(w.minutes),
    })),
    tasks: coreTasks,
    content: coreContent,
    contentRevenue: [],
    lines: [],
    range,
    ...(weights ? { weights: { ...weights, revenueAttributed: 0 } } : {}),
  }).map(redactContribution);
}

export interface TeamMemberView {
  id: string;
  name: string;
  email: string | null;
  role: string;
  type: string;
  active: boolean;
  joinedOn: string | null;
  profitShareBp: number | null;
}

/** Team row for a viewer: email owner-only, profit share partner-and-up only. */
export function toTeamMemberView(
  m: {
    id: string;
    name: string;
    email: string;
    role: string;
    type: string;
    active: boolean;
    joinedOn: string | null;
    profitShareBp: number;
  },
  viewer: { isOwner: boolean; isPartner: boolean },
): TeamMemberView {
  return {
    id: m.id,
    name: m.name,
    email: viewer.isOwner ? m.email : null,
    role: m.role,
    type: m.type,
    active: m.active,
    joinedOn: m.joinedOn,
    profitShareBp: viewer.isPartner ? m.profitShareBp : null,
  };
}
