import { createMember, setSetting, type Db } from "@aurelia/db";
import { createTestDb } from "@aurelia/db/testing";
import type { Role } from "./auth-core";
import type { ServiceCtx } from "./services/ctx";

export async function setup(opts: { role?: Role; gst?: boolean } = {}) {
  const { db, d1 } = await createTestDb();
  const owner = await createMember(
    db,
    {
      name: "Owner A",
      email: "owner.a@example.com",
      role: "owner",
      type: "partner",
      profitShareBp: 5000,
    },
    { actorId: null, allowPartialShares: true },
  );
  const other = await createMember(
    db,
    {
      name: "Partner B",
      email: "partner.b@example.com",
      role: "partner",
      type: "partner",
      profitShareBp: 5000,
    },
    { actorId: null, allowPartialShares: true },
  );
  if (opts.gst) {
    await setSetting(db, "gstRegistered", true, { actorId: null });
    await setSetting(db, "gstFiling", "monthly", { actorId: null });
  }
  const ctxFor = (role: Role, id = owner.id): ServiceCtx => ({
    db,
    viewer: { id, name: "Tester", email: "tester@example.com", role },
  });
  return {
    db,
    d1,
    ownerId: owner.id,
    otherId: other.id,
    ctx: ctxFor(opts.role ?? "partner"),
    ctxFor,
  };
}

export type { Db };
