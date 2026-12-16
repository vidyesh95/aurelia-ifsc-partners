import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema.ts";

/**
 * The D1 binding type. Derived from Drizzle so that this package does not require
 * `@cloudflare/workers-types` globals in every consuming app: where `D1Database` exists
 * (`env.DB`) this is exactly that type.
 */
export type D1Like = Parameters<typeof drizzle>[0];

/**
 * Wrap a D1 binding: `const db = createDb(env.DB)`.
 *
 * Note: D1 does not support interactive `BEGIN`/`COMMIT`, so never use `db.transaction()`.
 * Atomic multi-statement writes go through `db.batch([...])` (see `runBatch`).
 */
export function createDb(d1: D1Like) {
  return drizzle(d1, { schema });
}

export type Db = ReturnType<typeof createDb>;
export { schema };
