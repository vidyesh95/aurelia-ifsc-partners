/**
 * Shared plumbing for services: the context every service receives and a few lookups.
 * Services take `{ db, viewer }` and never touch `cloudflare:workers` or `next/*`, so they run
 * unchanged under the node test shim, server actions and API route handlers.
 */
import { toAccountDef, findMemberByEmail, getMember, listAccounts, type Db } from "@aurelia/db";
import type { AccountDef } from "@aurelia/core";
import { fieldError } from "../errors";
import type { Viewer } from "../auth-core";

export interface ServiceCtx {
  db: Db;
  viewer: Pick<Viewer, "id" | "role" | "email" | "name">;
}

/**
 * The member id to record as actor. The synthetic dev-bypass owner is not a row in `members`,
 * so it would violate foreign keys; it is recorded as "no actor".
 */
export function actorIdOf(viewer: Pick<Viewer, "id">): string | null {
  return viewer.id === "dev-bypass" ? null : viewer.id;
}

/** Member row for work logged "by me"; fails clearly for the synthetic dev user. */
export function requireRealMemberId(viewer: Pick<Viewer, "id">): string {
  if (viewer.id === "dev-bypass") {
    throw fieldError(
      "_form",
      "The dev bypass user is not a member. Seed the demo data or add yourself as a member first.",
    );
  }
  return viewer.id;
}

export async function activeAccountDefs(db: Db): Promise<AccountDef[]> {
  return (await listAccounts(db)).map(toAccountDef);
}

/** Resolve "<member id>" or "<member email>" to an active member id. */
export async function resolveMemberRef(db: Db, ref: string, field: string): Promise<string> {
  if (ref.includes("@")) {
    const m = await findMemberByEmail(db, ref);
    if (!m) throw fieldError(field, `No active member with email ${ref}`);
    return m.id;
  }
  const m = await getMember(db, ref);
  if (!m || !m.active) throw fieldError(field, "Choose an active member");
  return m.id;
}

/** Require `code` to be an active account of one of `types`. */
export function requireAccount(
  accounts: readonly AccountDef[],
  code: string,
  types: ReadonlyArray<AccountDef["type"]>,
  field: string,
): AccountDef {
  const acct = accounts.find((a) => a.code === code);
  if (!acct || !types.includes(acct.type)) {
    throw fieldError(field, `"${code}" is not a valid ${types.join(" or ")} account`);
  }
  return acct;
}
