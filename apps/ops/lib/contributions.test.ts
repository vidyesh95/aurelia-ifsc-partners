import { ACCOUNT_CODES, capitalIn, INDIA_DEFAULT_ACCOUNTS } from "@aurelia/core";
import {
  createContent,
  createTask,
  loadContributions,
  logWork,
  postEntry,
  updateTaskStatus,
} from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import {
  FINANCE_CONTRIBUTION_FIELDS,
  loadWorkContributions,
  redactContribution,
  toTeamMemberView,
} from "./contributions";
import { setup } from "./test-helpers";

const RANGE = { start: "2026-04-01", end: "2026-12-31" };

describe("loadWorkContributions (members and viewers)", () => {
  async function seeded() {
    const ctxs = await setup();
    const { db, ownerId, otherId } = ctxs;
    await logWork(
      db,
      { memberId: ownerId, date: "2026-11-02", minutes: 90, note: "edit" },
      { actorId: null },
    );
    await logWork(
      db,
      { memberId: otherId, date: "2026-11-03", minutes: 30, note: "script" },
      { actorId: null },
    );
    const t = await createTask(
      db,
      { title: "Ship", assigneeId: ownerId, impact: "revenue" },
      { actorId: null },
    );
    await updateTaskStatus(db, t.id, "done", { actorId: null });
    await createContent(
      db,
      {
        kind: "free",
        platform: "youtube",
        title: "V",
        status: "published",
        publishedAt: "2026-11-04",
        creatorId: ownerId,
      },
      { actorId: null },
    );
    // Finance that must never reach a member: capital and a profit share.
    await postEntry(
      db,
      capitalIn({
        date: "2026-11-01",
        memberId: ownerId,
        amount: 5_000_000,
        accounts: INDIA_DEFAULT_ACCOUNTS,
      }),
      { actorId: null },
    );
    return ctxs;
  }

  it("shows hours, tasks and content for every member, with finance fields null", async () => {
    const { db, ownerId, otherId } = await seeded();
    const rows = await loadWorkContributions(db, RANGE, {
      hours: 1,
      tasksDone: 1,
      contentShipped: 1,
    });
    const mine = rows.find((r) => r.memberId === ownerId)!;
    const theirs = rows.find((r) => r.memberId === otherId)!;
    expect(mine).toMatchObject({ hours: 1.5, tasksDoneTotal: 1, contentShipped: 1 });
    expect(theirs).toMatchObject({ hours: 0.5, tasksDoneTotal: 0, contentShipped: 0 });
    for (const r of rows) {
      for (const f of FINANCE_CONTRIBUTION_FIELDS) expect(r[f], `${r.name}.${f}`).toBeNull();
      expect(r.weightedScore).toBeTypeOf("number");
    }
    expect(JSON.stringify(rows)).not.toContain("5000000");
  });

  it("does not touch the journal at all", async () => {
    const { db, d1 } = await seeded();
    const queries: string[] = [];
    const prepare = d1.prepare.bind(d1);
    d1.prepare = ((sql: string) => {
      queries.push(sql);
      return prepare(sql);
    }) as typeof d1.prepare;
    await loadWorkContributions(db, RANGE);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.some((q) => /journal_lines|journal_entries/.test(q))).toBe(false);
    queries.length = 0;
    await loadContributions(db, RANGE);
    expect(queries.some((q) => /journal_lines/.test(q))).toBe(true);
  });

  it("matches the full loader on the work dimensions", async () => {
    const { db } = await seeded();
    const work = await loadWorkContributions(db, RANGE);
    const full = await loadContributions(db, RANGE);
    const pick = (r: {
      memberId: string;
      hours: number;
      tasksDoneTotal: number;
      contentShipped: number;
    }) => [r.memberId, r.hours, r.tasksDoneTotal, r.contentShipped] as const;
    expect(work.map(pick).sort()).toEqual(full.map(pick).sort());
    expect(full.find((r) => r.capitalIn > 0)).toBeTruthy();
    expect(ACCOUNT_CODES.PARTNER_CAPITAL).toBe("3000");
  });
});

describe("redaction helpers", () => {
  it("redactContribution nulls only finance fields", () => {
    const row = redactContribution({
      memberId: "m",
      name: "N",
      hours: 2,
      tasksDone: { revenue: 1, cost: 0, growth: 0, ops: 0, compliance: 0 },
      tasksDoneTotal: 1,
      contentShipped: 3,
      revenueAttributed: 100,
      capitalIn: 200,
      expensesPaidPersonally: 300,
      reimbursableOutstanding: 400,
      profitShareBp: 5000,
    });
    expect(row).toMatchObject({ hours: 2, tasksDoneTotal: 1, contentShipped: 3 });
    for (const f of FINANCE_CONTRIBUTION_FIELDS) expect(row[f]).toBeNull();
  });

  it("toTeamMemberView hides email below owner and profit share below partner", () => {
    const m = {
      id: "m",
      name: "N",
      email: "n@example.com",
      role: "member",
      type: "partner",
      active: true,
      joinedOn: null,
      profitShareBp: 2500,
    };
    expect(toTeamMemberView(m, { isOwner: false, isPartner: false })).toMatchObject({
      email: null,
      profitShareBp: null,
      name: "N",
    });
    expect(toTeamMemberView(m, { isOwner: false, isPartner: true })).toMatchObject({
      email: null,
      profitShareBp: 2500,
    });
    expect(toTeamMemberView(m, { isOwner: true, isPartner: true })).toMatchObject({
      email: "n@example.com",
      profitShareBp: 2500,
    });
  });
});
