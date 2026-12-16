import { createDb, type Db } from "../client.ts";
import { accountsSeedSql } from "../seed/accounts.india.ts";
import { createTestD1, type TestD1 } from "./d1.ts";
import { applyMigrations } from "./migrate.ts";

export * from "./d1.ts";
export * from "./migrate.ts";

/** Fresh in-memory D1 with migrations applied plus the India chart of accounts and settings. */
export async function createTestDb(): Promise<{ d1: TestD1; db: Db }> {
  const d1 = createTestD1();
  await applyMigrations(d1);
  await d1.exec(accountsSeedSql());
  return { d1, db: createDb(d1) };
}
