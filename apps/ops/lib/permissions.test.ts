import { describe, expect, it } from "vite-plus/test";
import { AuthError } from "./auth-core";
import {
  assertRole,
  canAssignTo,
  canEditContent,
  canEditTask,
  MIN_ROLE,
  reassignedContentFields,
} from "./permissions";

describe("assertRole", () => {
  it("allows equal or higher roles and throws 403 otherwise", () => {
    expect(() => assertRole("partner", MIN_ROLE.finance)).not.toThrow();
    expect(() => assertRole("owner", MIN_ROLE.finance)).not.toThrow();
    for (const role of ["viewer", "member"] as const) {
      expect(() => assertRole(role, MIN_ROLE.finance)).toThrowError(AuthError);
    }
    expect(() => assertRole("partner", MIN_ROLE.members)).toThrowError(AuthError);
  });
});

describe("task permissions", () => {
  const me = { id: "m1", role: "member" as const };
  it("members edit only their own or created tasks", () => {
    expect(canEditTask(me, { assigneeId: "m1", createdBy: null })).toBe(true);
    expect(canEditTask(me, { assigneeId: null, createdBy: "m1" })).toBe(true);
    expect(canEditTask(me, { assigneeId: "m2", createdBy: "m2" })).toBe(false);
  });
  it("partners edit any task; viewers none", () => {
    expect(canEditTask({ id: "p", role: "partner" }, { assigneeId: "m2", createdBy: "m2" })).toBe(
      true,
    );
    expect(canEditTask({ id: "v", role: "viewer" }, { assigneeId: "v", createdBy: "v" })).toBe(
      false,
    );
  });
  it("members can only assign to themselves", () => {
    expect(canAssignTo(me, "m1")).toBe(true);
    expect(canAssignTo(me, null)).toBe(true);
    expect(canAssignTo(me, "m2")).toBe(false);
    expect(canAssignTo({ id: "p", role: "partner" }, "m2")).toBe(true);
  });
});

describe("content permissions", () => {
  const member = { id: "m1", role: "member" as const };
  it("members edit only content they created or edit", () => {
    expect(canEditContent(member, { creatorId: "m1", editorId: null })).toBe(true);
    expect(canEditContent(member, { creatorId: "m2", editorId: "m1" })).toBe(true);
    expect(canEditContent(member, { creatorId: "m2", editorId: "m3" })).toBe(false);
    expect(canEditContent(member, { creatorId: null, editorId: null })).toBe(false);
  });
  it("partners and owners edit any content; viewers none", () => {
    const item = { creatorId: "x", editorId: null };
    expect(canEditContent({ id: "p", role: "partner" }, item)).toBe(true);
    expect(canEditContent({ id: "o", role: "owner" }, item)).toBe(true);
    expect(canEditContent({ id: "v", role: "viewer" }, { creatorId: "v", editorId: "v" })).toBe(
      false,
    );
  });
  it("reports which assignments a patch would change", () => {
    const cur = { creatorId: "a", editorId: null, productId: "p" };
    expect(reassignedContentFields(cur, { ...cur })).toEqual([]);
    expect(
      reassignedContentFields(cur, { creatorId: "b", editorId: "b", productId: null }),
    ).toEqual(["creatorId", "editorId", "productId"]);
  });
});
