import { and, asc, eq } from "drizzle-orm";
import { auditStatement, runBatch, type Actor } from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError, isUniqueViolation } from "../errors.ts";
import { newId } from "../ids.ts";
import { members, MEMBER_ROLES, MEMBER_TYPES, type Member } from "../schema.ts";
import { assertDate } from "./util.ts";

export const TOTAL_PROFIT_SHARE_BP = 10_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ShareHolder {
  id: string;
  name?: string;
  type: Member["type"];
  active: boolean;
  profitShareBp: number;
}

/**
 * Pure check of the profit-share rules. Returns a human-readable problem or `null`.
 * - Only active partners may hold a share; everyone else must be at 0.
 * - Shares must be whole basis points. With `allowPartial`, a total below 100% is accepted
 *   (use while onboarding partners one by one); a total above 100% never is.
 * - Otherwise the active partners must total exactly 10000 bp (100%), unless there are none.
 */
export function profitShareProblem(
  all: readonly ShareHolder[],
  opts: { allowPartial?: boolean } = {},
): string | null {
  for (const m of all) {
    if (!Number.isInteger(m.profitShareBp) || m.profitShareBp < 0 || m.profitShareBp > 10_000) {
      return `Profit share for ${m.name ?? m.id} must be a whole number of basis points between 0 and 10000`;
    }
    if (m.type !== "partner" && m.profitShareBp !== 0) {
      return `${m.name ?? m.id} is not a partner, so their profit share must be 0`;
    }
  }
  const partners = all.filter((m) => m.type === "partner" && m.active);
  if (partners.length === 0) return null;
  const total = partners.reduce((acc, m) => acc + m.profitShareBp, 0);
  if (total > TOTAL_PROFIT_SHARE_BP) {
    return `Profit shares of active partners add up to ${total / 100}%, which is more than 100%`;
  }
  if (total < TOTAL_PROFIT_SHARE_BP && !opts.allowPartial) {
    return `Profit shares of active partners must add up to 100%, but they add up to ${total / 100}%`;
  }
  return null;
}

async function loadShareHolders(db: Db): Promise<ShareHolder[]> {
  return db
    .select({
      id: members.id,
      name: members.name,
      type: members.type,
      active: members.active,
      profitShareBp: members.profitShareBp,
    })
    .from(members);
}

function normalizeEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  if (!EMAIL_RE.test(clean))
    throw new DbError("invalid", `"${email}" is not a valid email address`);
  return clean;
}

/** The active member with this email (case-insensitive), or `null`. */
export async function findMemberByEmail(
  db: Db,
  email: string,
  opts: { includeInactive?: boolean } = {},
): Promise<Member | null> {
  const clean = email.trim().toLowerCase();
  const cond = opts.includeInactive
    ? eq(members.email, clean)
    : and(eq(members.email, clean), eq(members.active, true));
  return (await db.select().from(members).where(cond).get()) ?? null;
}

export async function getMember(db: Db, id: string): Promise<Member | null> {
  return (await db.select().from(members).where(eq(members.id, id)).get()) ?? null;
}

export async function listMembers(
  db: Db,
  opts: { includeInactive?: boolean } = {},
): Promise<Member[]> {
  const q = db.select().from(members);
  return (opts.includeInactive ? q : q.where(eq(members.active, true))).orderBy(
    asc(members.name),
    asc(members.id),
  );
}

export interface MemberInput {
  name: string;
  email: string;
  role: Member["role"];
  type: Member["type"];
  profitShareBp?: number;
  joinedOn?: string | null;
  active?: boolean;
}

export interface MemberWriteOptions extends Actor {
  /** Accept active-partner shares totalling less than 100% (still never more). */
  allowPartialShares?: boolean;
}

function checkEnums(input: { role?: string; type?: string }): void {
  if (input.role !== undefined && !(MEMBER_ROLES as readonly string[]).includes(input.role)) {
    throw new DbError("invalid", `Unknown role "${input.role}"`);
  }
  if (input.type !== undefined && !(MEMBER_TYPES as readonly string[]).includes(input.type)) {
    throw new DbError("invalid", `Unknown member type "${input.type}"`);
  }
}

export async function createMember(
  db: Db,
  input: MemberInput,
  opts: MemberWriteOptions,
): Promise<{ id: string }> {
  checkEnums(input);
  const email = normalizeEmail(input.email);
  if (!input.name.trim()) throw new DbError("invalid", "name is required");
  if (input.joinedOn) assertDate(input.joinedOn, "joinedOn");
  const id = newId();
  const row = {
    id,
    name: input.name.trim(),
    email,
    role: input.role,
    type: input.type,
    profitShareBp: input.profitShareBp ?? 0,
    joinedOn: input.joinedOn ?? null,
    active: input.active ?? true,
  };
  const problem = profitShareProblem(
    [...(await loadShareHolders(db)), { ...row, name: row.name }],
    { allowPartial: opts.allowPartialShares ?? false },
  );
  if (problem) throw new DbError("invalid_profit_shares", problem);
  try {
    await runBatch(db, [
      db.insert(members).values(row),
      auditStatement(db, {
        actorId: opts.actorId,
        action: "member.create",
        entity: "member",
        entityId: id,
        details: { email, role: row.role, type: row.type, profitShareBp: row.profitShareBp },
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DbError("conflict", `A member with email ${email} exists`);
    throw err;
  }
  return { id };
}

export type MemberPatch = Partial<MemberInput>;

export async function updateMember(
  db: Db,
  id: string,
  patch: MemberPatch,
  opts: MemberWriteOptions,
): Promise<Member> {
  checkEnums(patch);
  const current = await getMember(db, id);
  if (!current) throw new DbError("not_found", `Member ${id} does not exist`);

  const set: Partial<typeof members.$inferInsert> = {};
  if (patch.name !== undefined) {
    if (!patch.name.trim()) throw new DbError("invalid", "name is required");
    set.name = patch.name.trim();
  }
  if (patch.email !== undefined) set.email = normalizeEmail(patch.email);
  if (patch.role !== undefined) set.role = patch.role;
  if (patch.type !== undefined) set.type = patch.type;
  if (patch.profitShareBp !== undefined) set.profitShareBp = patch.profitShareBp;
  if (patch.joinedOn !== undefined) {
    if (patch.joinedOn) assertDate(patch.joinedOn, "joinedOn");
    set.joinedOn = patch.joinedOn;
  }
  if (patch.active !== undefined) set.active = patch.active;
  if (Object.keys(set).length === 0) return current;

  const sharesTouched =
    patch.profitShareBp !== undefined || patch.type !== undefined || patch.active !== undefined;
  if (sharesTouched) {
    const next = (await loadShareHolders(db)).map((m) =>
      m.id === id
        ? {
            ...m,
            type: set.type ?? m.type,
            active: set.active ?? m.active,
            profitShareBp: set.profitShareBp ?? m.profitShareBp,
          }
        : m,
    );
    const problem = profitShareProblem(next, { allowPartial: opts.allowPartialShares ?? false });
    if (problem) throw new DbError("invalid_profit_shares", problem);
  }

  try {
    await runBatch(db, [
      db.update(members).set(set).where(eq(members.id, id)),
      auditStatement(db, {
        actorId: opts.actorId,
        action: "member.update",
        entity: "member",
        entityId: id,
        details: { ...set },
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new DbError("conflict", "A member with that email exists");
    throw err;
  }
  return (await getMember(db, id))!;
}

/**
 * Change several partners' shares in one atomic step. The resulting active-partner total must
 * be exactly 10000 bp. This is how you move from 100/0 to 50/50, or add/remove a partner.
 */
export async function setProfitShares(
  db: Db,
  shares: ReadonlyArray<{ memberId: string; profitShareBp: number }>,
  opts: Actor,
): Promise<void> {
  const all = await loadShareHolders(db);
  const byId = new Map(all.map((m) => [m.id, m]));
  for (const s of shares) {
    if (!byId.has(s.memberId))
      throw new DbError("not_found", `Member ${s.memberId} does not exist`);
  }
  const wanted = new Map(shares.map((s) => [s.memberId, s.profitShareBp]));
  const next = all.map((m) => ({ ...m, profitShareBp: wanted.get(m.id) ?? m.profitShareBp }));
  const problem = profitShareProblem(next);
  if (problem) throw new DbError("invalid_profit_shares", problem);
  await runBatch(db, [
    ...shares.map((s) =>
      db.update(members).set({ profitShareBp: s.profitShareBp }).where(eq(members.id, s.memberId)),
    ),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "member.set_profit_shares",
      entity: "member",
      details: { shares: shares.map((s) => ({ ...s })) },
    }),
  ]);
}
