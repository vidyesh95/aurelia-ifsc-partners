/**
 * Print seed SQL to stdout.
 *
 *   tsx src/seed/cli.ts accounts > accounts.sql
 *   tsx src/seed/cli.ts demo [--as-of YYYY-MM-DD] > demo.sql     # FAKE data, local only
 */
import { isValidDate, todayIST } from "@aurelia/core";
import { accountsSeedSql } from "./accounts.india.ts";
import { demoSeedSql } from "./demo.ts";

const USAGE = "usage: tsx src/seed/cli.ts accounts|demo [--as-of YYYY-MM-DD] > file.sql";

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  let asOf = todayIST();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--as-of" || arg.startsWith("--as-of=")) {
      const value = arg === "--as-of" ? rest[++i] : arg.slice("--as-of=".length);
      if (!value || !isValidDate(value)) {
        console.error(`--as-of needs a valid YYYY-MM-DD date\n${USAGE}`);
        return 2;
      }
      asOf = value;
    } else {
      console.error(`unknown argument "${arg}"\n${USAGE}`);
      return 2;
    }
  }
  if (command === "accounts") process.stdout.write(accountsSeedSql());
  else if (command === "demo") process.stdout.write(demoSeedSql(asOf));
  else {
    console.error(USAGE);
    return 2;
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
