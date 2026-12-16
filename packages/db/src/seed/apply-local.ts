/**
 * Apply a seed to the LOCAL D1 database used by `vp dev` / `cf ... --local`.
 *
 *   node packages/db/src/seed/apply-local.ts accounts
 *   node packages/db/src/seed/apply-local.ts demo [--as-of YYYY-MM-DD]     # FAKE data
 *
 * Why a script instead of `cf d1 raw --sql="$(...)"`: D1 rejects statements over 100 KB and
 * Linux caps a single argument at 128 KB, and the demo seed is ~300 KB. We split the script
 * into statements, group them into ~60 KB batches and run each batch through `cf d1 raw`.
 *
 * Refuses to touch anything but the local simulator (`--local` is always passed).
 */
import { isValidDate, todayIST } from "@aurelia/core";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { accountsSeedSql } from "./accounts.india.ts";
import { demoSeedSql } from "./demo.ts";
import { chunkStatements, splitSqlStatements } from "./sql.ts";

/**
 * Stable id for the local database. `cf d1 ... --local` only accepts a UUID (not the name or
 * binding), and the Worker config must use the same id so `vp dev` shares this database.
 * Keep in sync with the `db:*:local` scripts in the root package.json (a test checks that).
 */
export const LOCAL_DB_ID = "a07e1a00-0000-4000-8000-0000000a0001";
export const LOCAL_PERSIST_DIR = ".local-state";

const repoRoot = resolve(import.meta.dirname, "../../../..");

function cfBinary(): string {
  const local = join(repoRoot, "node_modules/.bin/cf");
  return existsSync(local) ? local : "cf";
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  let asOf = todayIST();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    const value = arg === "--as-of" ? rest[++i] : arg.startsWith("--as-of=") ? arg.slice(8) : null;
    if (value === null || value === undefined || !isValidDate(value)) {
      console.error(`unexpected argument "${arg}" (usage: accounts | demo [--as-of YYYY-MM-DD])`);
      return 2;
    }
    asOf = value;
  }
  if (command !== "accounts" && command !== "demo") {
    console.error("usage: apply-local.ts accounts|demo [--as-of YYYY-MM-DD]");
    return 2;
  }
  const script = command === "accounts" ? accountsSeedSql() : demoSeedSql(asOf);
  const batches = chunkStatements(splitSqlStatements(script));
  console.error(
    `Applying ${command} seed to local D1 ${LOCAL_DB_ID} in ${batches.length} batch(es)...`,
  );
  for (const [i, sql] of batches.entries()) {
    try {
      execFileSync(
        cfBinary(),
        [
          "d1",
          "raw",
          LOCAL_DB_ID,
          "--local",
          "--persist-to",
          LOCAL_PERSIST_DIR,
          `--sql=${sql}`,
          "-q",
        ],
        { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"] },
      );
    } catch {
      console.error(
        `batch ${i + 1}/${batches.length} failed (did you run \`pnpm db:migrate:local\` first?)`,
      );
      return 1;
    }
  }
  console.error("Done.");
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
