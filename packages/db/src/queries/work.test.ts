import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import { createMember } from "./members.ts";
import {
  createProject,
  createTask,
  deleteTask,
  getTask,
  isValidRecurrence,
  listContributions,
  listTasks,
  listWorkLogs,
  logWork,
  nextOccurrence,
  recordContribution,
  updateTask,
  updateTaskStatus,
} from "./work.ts";

let db: Db;
let d1: TestD1;
let me: string;
let actor: { actorId: string };

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  ({ id: me } = await createMember(
    db,
    { name: "Me", email: "me@example.com", role: "owner", type: "partner", profitShareBp: 10000 },
    { actorId: null },
  ));
  actor = { actorId: me };
});

describe("nextOccurrence", () => {
  it("handles monthly rules, month ends and year rollover", () => {
    expect(nextOccurrence("monthly:20", "2026-12-16")).toBe("2026-12-20");
    expect(nextOccurrence("monthly:20", "2026-12-20")).toBe("2027-01-20");
    expect(nextOccurrence("monthly:20", "2026-12-31")).toBe("2027-01-20");
    expect(nextOccurrence("monthly:31", "2027-01-31")).toBe("2027-02-28");
    expect(nextOccurrence("monthly:31", "2027-02-28")).toBe("2027-03-31");
    expect(nextOccurrence("monthly:1", "2026-12-01")).toBe("2027-01-01");
  });
  it("handles daily and weekly rules", () => {
    expect(nextOccurrence("daily", "2026-12-31")).toBe("2027-01-01");
    // 2026-12-16 is a Wednesday (ISO 3)
    expect(nextOccurrence("weekly:3", "2026-12-16")).toBe("2026-12-23");
    expect(nextOccurrence("weekly:5", "2026-12-16")).toBe("2026-12-18");
    expect(nextOccurrence("weekly:1", "2026-12-16")).toBe("2026-12-21");
    expect(nextOccurrence("weekly:7", "2026-12-20")).toBe("2026-12-27");
  });
  it("validates rules", () => {
    for (const ok of ["daily", "weekly:1", "weekly:7", "monthly:1", "monthly:31"])
      expect(isValidRecurrence(ok)).toBe(true);
    for (const bad of ["monthly:0", "monthly:32", "weekly:8", "yearly", "monthly", ""])
      expect(isValidRecurrence(bad)).toBe(false);
    expect(() => nextOccurrence("yearly", "2026-12-16")).toThrow(RangeError);
  });
});

describe("tasks", () => {
  it("sets completed_at on done and clears it when reopened", async () => {
    const { id } = await createTask(
      db,
      { title: "Write", assigneeId: me, impact: "growth" },
      actor,
    );
    const done = await updateTaskStatus(db, id, "done", actor);
    expect(done.task.status).toBe("done");
    expect(done.task.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(done.next).toBeNull();
    const reopened = await updateTaskStatus(db, id, "doing", actor);
    expect(reopened.task.completedAt).toBeNull();
    expect((await updateTaskStatus(db, id, "doing", actor)).next).toBeNull(); // no-op
  });

  it("spawns the next occurrence when a recurring task is completed", async () => {
    const { id: projectId } = await createProject(db, { name: "Compliance" }, actor);
    const { id } = await createTask(
      db,
      {
        title: "File GSTR-3B",
        projectId,
        assigneeId: me,
        impact: "compliance",
        priority: 2,
        dueOn: "2026-12-20",
        recurrence: "monthly:20",
        estimateMinutes: 60,
      },
      actor,
    );
    const res = await updateTaskStatus(db, id, "done", { ...actor, today: "2026-12-16" });
    expect(res.next).toMatchObject({
      title: "File GSTR-3B",
      projectId,
      assigneeId: me,
      impact: "compliance",
      priority: 2,
      dueOn: "2027-01-20",
      recurrence: "monthly:20",
      estimateMinutes: 60,
      status: "todo",
      completedAt: null,
      createdBy: me,
    });
    expect(res.next!.id).not.toBe(id);

    // Re-completing does not duplicate the January task.
    await updateTaskStatus(db, id, "todo", actor);
    const again = await updateTaskStatus(db, id, "done", actor);
    expect(again.next).toBeNull();
    expect(await listTasks(db, { open: true })).toHaveLength(1);
    // Completing the spawned task chains the next one.
    const chain = await updateTaskStatus(db, res.next!.id, "done", {
      ...actor,
      today: "2026-12-16",
    });
    expect(chain.next?.dueOn).toBe("2027-02-20");
  });

  it("spawns exactly one successor when the same task is completed concurrently", async () => {
    const { id } = await createTask(
      db,
      { title: "Daily standup", assigneeId: me, dueOn: "2026-12-20", recurrence: "daily" },
      actor,
    );
    const today = { ...actor, today: "2026-12-16" };
    const results = await Promise.all([
      updateTaskStatus(db, id, "done", today),
      updateTaskStatus(db, id, "done", today),
      updateTaskStatus(db, id, "done", today),
    ]);
    expect(results.filter((r) => r.next !== null)).toHaveLength(1);
    expect(await d1.prepare("select count(*) as c from tasks").first("c")).toBe(2);
    expect(
      await d1
        .prepare("select count(*) as c from tasks where recurs_from_task_id = ?")
        .bind(id)
        .first("c"),
    ).toBe(1);
    // Only the call that completed the task leaves an audit row.
    expect(
      await d1
        .prepare(
          "select count(*) as c from audit_log where action = 'task.status' and entity_id = ?",
        )
        .bind(id)
        .first("c"),
    ).toBe(1);
  });

  it("never spawns twice for one task, even after reopening it", async () => {
    const { id } = await createTask(
      db,
      { title: "Weekly", dueOn: "2026-12-16", recurrence: "weekly:1" },
      actor,
    );
    const today = { ...actor, today: "2026-12-16" };
    expect((await updateTaskStatus(db, id, "done", today)).next).not.toBeNull();
    await updateTaskStatus(db, id, "todo", today);
    expect((await updateTaskStatus(db, id, "done", today)).next).toBeNull();
    expect(await d1.prepare("select count(*) as c from tasks").first("c")).toBe(2);
    // The UNIQUE index backs this up at the database level.
    await expect(
      d1
        .prepare("insert into tasks (id, title, recurs_from_task_id) values ('dup', 'x', ?)")
        .bind(id)
        .run(),
    ).rejects.toThrow(/UNIQUE/);
    // Deleting the original keeps the successor (link is set null).
    await deleteTask(db, id, actor);
    expect(await d1.prepare("select count(*) as c from tasks").first("c")).toBe(1);
  });

  it("computes the next due date from max(dueOn, today), never in the past", async () => {
    const mk = (title: string, dueOn: string | null, recurrence: string) =>
      createTask(db, { title, dueOn, recurrence }, actor).then((r) => r.id);
    const today = { ...actor, today: "2026-12-16" };
    const overdueDaily = await mk("overdue daily", "2026-12-01", "daily");
    expect((await updateTaskStatus(db, overdueDaily, "done", today)).next?.dueOn).toBe(
      "2026-12-17",
    );
    const futureDaily = await mk("future daily", "2026-12-20", "daily");
    expect((await updateTaskStatus(db, futureDaily, "done", today)).next?.dueOn).toBe("2026-12-21");
    const overdueWeekly = await mk("overdue weekly", "2026-11-02", "weekly:1");
    expect((await updateTaskStatus(db, overdueWeekly, "done", today)).next?.dueOn).toBe(
      "2026-12-21",
    );
    const overdueMonthly = await mk("overdue monthly", "2026-10-20", "monthly:20");
    expect((await updateTaskStatus(db, overdueMonthly, "done", today)).next?.dueOn).toBe(
      "2026-12-20",
    );
    const undated = await mk("undated", null, "daily");
    expect((await updateTaskStatus(db, undated, "done", today)).next?.dueOn).toBe("2026-12-17");
  });

  it("does not spawn for non-recurring tasks", async () => {
    const { id } = await createTask(db, { title: "One-off", dueOn: "2026-12-20" }, actor);
    expect((await updateTaskStatus(db, id, "done", actor)).next).toBeNull();
    expect(await listTasks(db, {})).toHaveLength(1);
  });

  it("validates input and reports missing tasks", async () => {
    await expect(createTask(db, { title: "  " }, actor)).rejects.toMatchObject({ code: "invalid" });
    await expect(createTask(db, { title: "x", priority: 9 }, actor)).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(createTask(db, { title: "x", recurrence: "yearly" }, actor)).rejects.toMatchObject(
      { code: "invalid" },
    );
    await expect(createTask(db, { title: "x", dueOn: "2026-13-40" }, actor)).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(updateTaskStatus(db, "nope", "done", actor)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("lists with filters, soonest due first and undated last", async () => {
    await createTask(db, { title: "undated", assigneeId: me }, actor);
    await createTask(db, { title: "later", dueOn: "2026-12-30", assigneeId: me }, actor);
    await createTask(db, { title: "soon", dueOn: "2026-12-17", priority: 1 }, actor);
    const { id: doneId } = await createTask(db, { title: "done", dueOn: "2026-12-10" }, actor);
    await updateTaskStatus(db, doneId, "done", actor);

    expect((await listTasks(db, {})).map((t) => t.title)).toEqual([
      "done",
      "soon",
      "later",
      "undated",
    ]);
    expect(
      (await listTasks(db, { open: true, dueOnOrBefore: "2026-12-23" })).map((t) => t.title),
    ).toEqual(["soon"]);
    expect((await listTasks(db, { assigneeId: me })).map((t) => t.title)).toEqual([
      "later",
      "undated",
    ]);
    expect((await listTasks(db, { status: ["done", "doing"] })).map((t) => t.title)).toEqual([
      "done",
    ]);
    expect((await listTasks(db, { assigneeId: me }))[0]!.assigneeName).toBe("Me");
  });

  it("updates fields and deletes (work logs keep existing, task link cleared)", async () => {
    const { id } = await createTask(db, { title: "T" }, actor);
    const updated = await updateTask(
      db,
      id,
      { title: " T2 ", dueOn: "2026-12-31", assigneeId: me },
      actor,
    );
    expect(updated).toMatchObject({ title: "T2", dueOn: "2026-12-31", assigneeId: me });
    await logWork(db, { memberId: me, taskId: id, date: "2026-12-15", minutes: 30 }, actor);
    await deleteTask(db, id, actor);
    expect(await getTask(db, id)).toBeNull();
    expect((await listWorkLogs(db, {}))[0]!.taskId).toBeNull();
  });
});

describe("work logs and contributions", () => {
  it("logs work and filters by range and member in SQL", async () => {
    const { id: other } = await createMember(
      db,
      { name: "Other", email: "o@example.com", role: "member", type: "contractor" },
      actor,
    );
    await logWork(db, { memberId: me, date: "2026-12-01", minutes: 60, note: "a" }, actor);
    await logWork(db, { memberId: me, date: "2026-12-10", minutes: 90 }, actor);
    await logWork(
      db,
      {
        memberId: other,
        date: "2026-12-10",
        minutes: 120,
        deliverableUrl: "https://example.com/x",
      },
      actor,
    );
    expect(await listWorkLogs(db, { start: "2026-12-05", end: "2026-12-31" })).toHaveLength(2);
    expect(
      (await listWorkLogs(db, { start: "2026-12-05", end: "2026-12-31" }, me)).map(
        (l) => l.minutes,
      ),
    ).toEqual([90]);
    expect(await listWorkLogs(db, {})).toHaveLength(3);
    await expect(
      logWork(db, { memberId: me, date: "2026-12-01", minutes: 0 }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      logWork(db, { memberId: me, date: "2026-12-01", minutes: 10.5 }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      logWork(db, { memberId: "ghost", date: "2026-12-01", minutes: 10 }, actor),
    ).rejects.toThrow();
    expect(
      await d1.prepare("select count(*) as c from audit_log where action = 'work.log'").first("c"),
    ).toBe(3);
  });

  it("records contributions", async () => {
    await recordContribution(
      db,
      { memberId: me, kind: "capital", date: "2026-12-01", valuePaise: 500_000, note: "seed" },
      actor,
    );
    await recordContribution(
      db,
      { memberId: me, kind: "work", date: "2026-12-05", minutes: 120 },
      actor,
    );
    expect(await listContributions(db, { start: "2026-12-02", end: "2026-12-31" })).toHaveLength(1);
    await expect(
      recordContribution(db, { memberId: me, kind: "gift" as never, date: "2026-12-05" }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});
