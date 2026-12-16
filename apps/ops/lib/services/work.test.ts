import { createTask } from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import { getDigest } from "../api-handlers";
import { AuthError } from "../auth-core";
import { setup } from "../test-helpers";
import { changeTaskStatus, saveTask } from "./work";

describe("task permissions in services", () => {
  it("members change only their own tasks and cannot assign to others", async () => {
    const { db, ctxFor, ownerId, otherId } = await setup();
    const mine = await createTask(db, { title: "Mine", assigneeId: ownerId }, { actorId: ownerId });
    const theirs = await createTask(
      db,
      { title: "Theirs", assigneeId: otherId },
      { actorId: otherId },
    );
    const member = ctxFor("member", ownerId);
    await expect(
      changeTaskStatus(member, { taskId: mine.id, status: "doing" }),
    ).resolves.toBeDefined();
    await expect(
      changeTaskStatus(member, { taskId: theirs.id, status: "doing" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(saveTask(member, { title: "x", assigneeId: otherId })).rejects.toMatchObject({
      fieldErrors: { assigneeId: expect.any(Array) },
    });
    await expect(saveTask(ctxFor("viewer", ownerId), { title: "x" })).rejects.toBeInstanceOf(
      AuthError,
    );
  });
  it("partners edit any task and estimate text becomes minutes", async () => {
    const { db, ctx, otherId } = await setup();
    const { id } = await saveTask(ctx, {
      title: "Plan",
      estimate: "1:30",
      assigneeId: otherId,
      priority: "2",
      impact: "revenue",
    });
    const row = await db.query.tasks.findFirst({ where: (t, { eq }) => eq(t.id, id) });
    expect(row).toMatchObject({
      estimateMinutes: 90,
      priority: 2,
      impact: "revenue",
      assigneeId: otherId,
    });
  });
});

describe("digest endpoint", () => {
  it("returns asOf and payload for partners only", async () => {
    const { ctx, ctxFor } = await setup();
    const r = await getDigest(ctx);
    expect(r.body).toMatchObject({ asOf: expect.any(String), payload: { currency: "INR" } });
    await expect(getDigest(ctxFor("member"))).rejects.toBeInstanceOf(AuthError);
  });
});
