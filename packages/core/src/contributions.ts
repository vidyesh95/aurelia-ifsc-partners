/**
 * Partner contribution tracking.
 *
 * IMPORTANT: profit split follows the partnership agreement (`profitShareBp`) and never the
 * contribution score. Everything in `memberContributions` besides `profitShareBp` is
 * informational: it helps partners see who is doing what, nothing more.
 */
import { ACCOUNT_CODES } from "./accounts.ts";
import { inRange, type DateRange } from "./fy.ts";
import { allocate, type Paise } from "./money.ts";
import type { LedgerLine } from "./reports.ts";

export const IMPACT_TAGS = ["revenue", "cost", "growth", "ops", "compliance"] as const;
export type ImpactTag = (typeof IMPACT_TAGS)[number];

export interface ContributionMember {
  id: string;
  name: string;
  /** Agreed share of profit in bp (all partners together = 10_000). */
  profitShareBp: number;
}

export interface ContributionWorkLog {
  memberId: string;
  date: string;
  minutes: number;
}

export interface ContributionTask {
  id: string;
  assigneeId: string;
  status: "todo" | "doing" | "done";
  impact: ImpactTag;
  /** Date the task was completed; tasks without one are not counted. */
  completedAt?: string | null;
}

export interface ContributionContent {
  id: string;
  kind: "free" | "premium";
  publishedAt?: string | null;
  creatorId?: string | null;
  editorId?: string | null;
}

export interface ContentRevenue {
  contentId: string;
  /** Revenue attributable to this content (paise). Optional `date` filters to `range`. */
  amount: Paise;
  date?: string;
}

export interface RevenueSplit {
  creatorBp: number;
  editorBp: number;
}

export const DEFAULT_REVENUE_SPLIT: RevenueSplit = { creatorBp: 7000, editorBp: 3000 };

/** Relative importance of each metric in the informational score (any non-negative numbers). */
export interface ScoreWeights {
  hours: number;
  tasksDone: number;
  contentShipped: number;
  revenueAttributed: number;
}

export interface MemberContribution {
  memberId: string;
  name: string;
  hours: number;
  tasksDone: Record<ImpactTag, number>;
  tasksDoneTotal: number;
  contentShipped: number;
  revenueAttributed: Paise;
  /** Capital introduced in the range (credits less debits on 3000). */
  capitalIn: Paise;
  /** Out-of-pocket spend booked in the range (credits to 2000). */
  expensesPaidPersonally: Paise;
  /** Still owed to the member at the end of the range (cumulative 2000 balance). */
  reimbursableOutstanding: Paise;
  profitShareBp: number;
  /** 0-100, only present when `weights` are supplied. INFORMATIONAL ONLY: never use for payouts. */
  weightedScore?: number;
}

export interface MemberContributionsInput {
  members: readonly ContributionMember[];
  workLogs: readonly ContributionWorkLog[];
  tasks: readonly ContributionTask[];
  content: readonly ContributionContent[];
  contentRevenue: readonly ContentRevenue[];
  lines: readonly LedgerLine[];
  range: DateRange;
  /** Default 70% creator / 30% editor. If a piece has only one of them they get 100%. */
  revenueSplit?: RevenueSplit;
  /** When given, each member gets a `weightedScore`. */
  weights?: ScoreWeights;
}

function emptyTaskCounts(): Record<ImpactTag, number> {
  return { revenue: 0, cost: 0, growth: 0, ops: 0, compliance: 0 };
}

export function memberContributions(input: MemberContributionsInput): MemberContribution[] {
  const { range } = input;
  const split = input.revenueSplit ?? DEFAULT_REVENUE_SPLIT;
  const rows = new Map<string, MemberContribution>(
    input.members.map((m) => [
      m.id,
      {
        memberId: m.id,
        name: m.name,
        hours: 0,
        tasksDone: emptyTaskCounts(),
        tasksDoneTotal: 0,
        contentShipped: 0,
        revenueAttributed: 0,
        capitalIn: 0,
        expensesPaidPersonally: 0,
        reimbursableOutstanding: 0,
        profitShareBp: m.profitShareBp,
      },
    ]),
  );

  const minutes = new Map<string, number>();
  for (const w of input.workLogs) {
    if (inRange(w.date, range)) minutes.set(w.memberId, (minutes.get(w.memberId) ?? 0) + w.minutes);
  }
  for (const [id, mins] of minutes) {
    const row = rows.get(id);
    if (row) row.hours = Math.round((mins / 60) * 100) / 100;
  }

  for (const t of input.tasks) {
    if (t.status !== "done" || !t.completedAt || !inRange(t.completedAt, range)) continue;
    const row = rows.get(t.assigneeId);
    if (!row) continue;
    row.tasksDone[t.impact] += 1;
    row.tasksDoneTotal += 1;
  }

  const contentById = new Map(input.content.map((c) => [c.id, c]));
  for (const c of input.content) {
    if (!c.publishedAt || !inRange(c.publishedAt, range)) continue;
    const people = new Set([c.creatorId, c.editorId].filter((x): x is string => !!x));
    for (const id of people) {
      const row = rows.get(id);
      if (row) row.contentShipped += 1;
    }
  }

  for (const r of input.contentRevenue) {
    if (r.date !== undefined && !inRange(r.date, range)) continue;
    const c = contentById.get(r.contentId);
    if (!c) continue;
    const creator = c.creatorId ?? null;
    const editor = c.editorId ?? null;
    let shares: Array<[string, Paise]>;
    if (creator && editor && creator !== editor) {
      const [a, b] = allocate(r.amount, [split.creatorBp, split.editorBp]) as [Paise, Paise];
      shares = [
        [creator, a],
        [editor, b],
      ];
    } else if (creator ?? editor) {
      shares = [[(creator ?? editor)!, r.amount]];
    } else {
      shares = [];
    }
    for (const [id, amount] of shares) {
      const row = rows.get(id);
      if (row) row.revenueAttributed += amount;
    }
  }

  for (const l of input.lines) {
    if (!l.memberId) continue;
    const row = rows.get(l.memberId);
    if (!row) continue;
    if (l.accountCode === ACCOUNT_CODES.PARTNER_CAPITAL && inRange(l.date, range)) {
      row.capitalIn += l.credit - l.debit;
    } else if (l.accountCode === ACCOUNT_CODES.REIMBURSEMENTS_PAYABLE) {
      if (inRange(l.date, range)) row.expensesPaidPersonally += l.credit;
      if (l.date <= range.end) row.reimbursableOutstanding += l.credit - l.debit;
    }
  }

  const result = [...rows.values()];
  if (input.weights) applyScores(result, input.weights);
  return result;
}

function applyScores(rows: MemberContribution[], w: ScoreWeights): void {
  const metrics: Array<[number, (r: MemberContribution) => number]> = [
    [w.hours, (r) => r.hours],
    [w.tasksDone, (r) => r.tasksDoneTotal],
    [w.contentShipped, (r) => r.contentShipped],
    [w.revenueAttributed, (r) => Math.max(0, r.revenueAttributed)],
  ];
  const weightTotal = metrics.reduce((acc, [weight]) => acc + Math.max(0, weight), 0);
  for (const row of rows) {
    if (weightTotal <= 0) {
      row.weightedScore = 0;
      continue;
    }
    let score = 0;
    for (const [weight, pick] of metrics) {
      const total = rows.reduce((acc, r) => acc + pick(r), 0);
      if (weight > 0 && total > 0) score += (Math.max(0, weight) * pick(row)) / total;
    }
    row.weightedScore = Math.round((score / weightTotal) * 1000) / 10;
  }
}

export interface ProfitShare {
  id: string;
  profitShareBp: number;
}

export interface ProfitDistributionRow {
  memberId: string;
  amount: Paise;
}

/**
 * Split net profit between partners strictly by their agreed `profitShareBp` (must total
 * 10_000). Parts always add up to exactly `netProfit` (largest remainder, see `allocate`). A
 * negative `netProfit` (loss) is shared in the same proportions.
 *
 * Profit split follows the partnership agreement and never the contribution score.
 */
export function profitDistribution(
  netProfit: Paise,
  members: readonly ProfitShare[],
): ProfitDistributionRow[] {
  const totalBp = members.reduce((acc, m) => acc + m.profitShareBp, 0);
  if (totalBp !== 10_000) {
    throw new RangeError(`profit shares must add up to 10000 bp (100%), got ${totalBp}`);
  }
  const parts = allocate(
    netProfit,
    members.map((m) => m.profitShareBp),
  );
  return members.map((m, i) => ({ memberId: m.id, amount: parts[i]! }));
}
