import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import {
  createMember,
  findMemberByEmail,
  listMembers,
  profitShareProblem,
  setProfitShares,
  updateMember,
} from "./members.ts";

let db: Db;
let d1: TestD1;
const ctx = { actorId: null };

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
});

const partner = (name: string, bp: number) => ({
  name,
  email: `${name.toLowerCase()}@example.com`,
  role: "partner" as const,
  type: "partner" as const,
  profitShareBp: bp,
});

describe("members", () => {
  it("lower-cases emails, finds active members only, and keeps the auth query columns", async () => {
    const { id } = await createMember(
      db,
      {
        name: "Asha",
        email: "  Asha@Example.COM ",
        role: "owner",
        type: "partner",
        profitShareBp: 10000,
      },
      ctx,
    );
    expect(await findMemberByEmail(db, "ASHA@example.com")).toMatchObject({
      id,
      email: "asha@example.com",
      role: "owner",
      active: true,
    });
    // the exact query apps/ops auth runs
    const row = await d1
      .prepare("SELECT id, name, email, role, active FROM members WHERE email = ? AND active = 1")
      .bind("asha@example.com")
      .first();
    expect(row).toEqual({ id, name: "Asha", email: "asha@example.com", role: "owner", active: 1 });

    await updateMember(db, id, { active: false }, { ...ctx, allowPartialShares: true });
    expect(await findMemberByEmail(db, "asha@example.com")).toBeNull();
    expect(
      await findMemberByEmail(db, "asha@example.com", { includeInactive: true }),
    ).not.toBeNull();
    expect(await listMembers(db)).toHaveLength(0);
    expect(await listMembers(db, { includeInactive: true })).toHaveLength(1);
  });

  it("rejects duplicate and invalid emails", async () => {
    await createMember(
      db,
      { name: "A", email: "a@example.com", role: "viewer", type: "employee" },
      ctx,
    );
    await expect(
      createMember(
        db,
        { name: "A2", email: "A@example.com", role: "viewer", type: "employee" },
        ctx,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      createMember(db, { name: "B", email: "not-an-email", role: "viewer", type: "employee" }, ctx),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("profit share validation", () => {
  it("requires active partners to total exactly 100%", async () => {
    await expect(createMember(db, partner("Asha", 5000), ctx)).rejects.toMatchObject({
      code: "invalid_profit_shares",
      message: expect.stringContaining("must add up to 100%"),
    });
    await createMember(db, partner("Asha", 10000), ctx);
    // A second partner at 50% would make 150%.
    await expect(createMember(db, partner("Ben", 5000), ctx)).rejects.toMatchObject({
      code: "invalid_profit_shares",
      message: expect.stringContaining("more than 100%"),
    });
    expect(await listMembers(db)).toHaveLength(1);
  });

  it("onboards partners step by step with allowPartialShares, never above 100%", async () => {
    const opts = { ...ctx, allowPartialShares: true };
    const a = await createMember(db, partner("Asha", 5000), opts);
    await expect(createMember(db, partner("Ben", 6000), opts)).rejects.toMatchObject({
      code: "invalid_profit_shares",
    });
    await createMember(db, partner("Ben", 5000), ctx); // strict: now totals 10000
    await expect(updateMember(db, a.id, { profitShareBp: 6000 }, ctx)).rejects.toMatchObject({
      code: "invalid_profit_shares",
    });
    // contractors never hold a share
    await expect(
      createMember(
        db,
        {
          name: "Cy",
          email: "cy@example.com",
          role: "member",
          type: "contractor",
          profitShareBp: 100,
        },
        ctx,
      ),
    ).rejects.toMatchObject({
      code: "invalid_profit_shares",
      message: expect.stringContaining("not a partner"),
    });
    await createMember(
      db,
      { name: "Cy", email: "cy@example.com", role: "member", type: "contractor" },
      ctx,
    );
  });

  it("setProfitShares moves several partners atomically", async () => {
    const a = await createMember(db, partner("Asha", 10000), ctx);
    const b = await createMember(db, partner("Ben", 0), ctx);
    await setProfitShares(
      db,
      [
        { memberId: a.id, profitShareBp: 6000 },
        { memberId: b.id, profitShareBp: 4000 },
      ],
      ctx,
    );
    expect((await listMembers(db)).map((m) => m.profitShareBp).sort()).toEqual([4000, 6000]);
    await expect(
      setProfitShares(
        db,
        [
          { memberId: a.id, profitShareBp: 7000 },
          { memberId: b.id, profitShareBp: 4000 },
        ],
        ctx,
      ),
    ).rejects.toMatchObject({ code: "invalid_profit_shares" });
    expect((await listMembers(db)).map((m) => m.profitShareBp).sort()).toEqual([4000, 6000]);
    await expect(
      setProfitShares(db, [{ memberId: "zzz", profitShareBp: 1 }], ctx),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("deactivating a partner must leave the rest at 100%", async () => {
    const a = await createMember(db, partner("Asha", 5000), { ...ctx, allowPartialShares: true });
    const b = await createMember(db, partner("Ben", 5000), ctx);
    await expect(updateMember(db, b.id, { active: false }, ctx)).rejects.toMatchObject({
      code: "invalid_profit_shares",
    });
    await setProfitShares(
      db,
      [
        { memberId: a.id, profitShareBp: 10000 },
        { memberId: b.id, profitShareBp: 0 },
      ],
      ctx,
    );
    await updateMember(db, b.id, { active: false }, ctx);
    expect((await listMembers(db)).map((m) => m.name)).toEqual(["Asha"]);
  });

  it("does not block unrelated edits", async () => {
    const a = await createMember(db, partner("Asha", 5000), { ...ctx, allowPartialShares: true });
    const updated = await updateMember(db, a.id, { name: "Asha K" }, ctx);
    expect(updated.name).toBe("Asha K");
  });

  it("profitShareProblem is pure", () => {
    const m = (
      id: string,
      bp: number,
      active = true,
      type: "partner" | "contractor" = "partner",
    ) => ({ id, profitShareBp: bp, active, type });
    expect(profitShareProblem([])).toBeNull();
    expect(profitShareProblem([m("a", 0, true, "contractor")])).toBeNull();
    expect(profitShareProblem([m("a", 5000), m("b", 5000)])).toBeNull();
    expect(profitShareProblem([m("a", 5000), m("b", 5000, false)])).toMatch(/50%/);
    expect(profitShareProblem([m("a", 5000)], { allowPartial: true })).toBeNull();
    expect(profitShareProblem([m("a", 33.3), m("b", 9966.7)])).toMatch(/whole number/);
  });
});
