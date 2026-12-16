import { env } from "cloudflare:workers";
import { createDb, type Db } from "@aurelia/db";

/** Drizzle handle over the D1 binding. Never call `db.transaction()` (D1 rejects BEGIN). */
export function getDb(): Db {
  return createDb(env.DB);
}
