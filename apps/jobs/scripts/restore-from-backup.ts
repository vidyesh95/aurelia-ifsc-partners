/**
 * Turn a downloaded B2 backup into SQL you can load into D1.
 *
 *   node apps/jobs/scripts/restore-from-backup.ts <backup-dir> [--out <dir>] [--rows 40]
 *                                                  [--on-conflict fail|ignore|replace]
 *
 * `<backup-dir>` is a local copy of one `backups/<YYYY-MM-DD>/` folder downloaded from the private
 * Backblaze B2 bucket (b2 CLI or any S3 tool, docs/playbooks/restore.md); it must contain
 * `manifest.json` and the NDJSON files it lists. The script writes numbered `.sql` files into
 * `--out` (default `<backup-dir>/restore-sql`), tables in foreign-key order, a few rows per
 * INSERT and a few INSERTs per file, so each file stays under D1's statement size limits.
 * It never connects to anything; you run the files yourself (see docs/playbooks/restore.md).
 *
 * Restore into a database that has the migrations applied but NO seed data (otherwise rows
 * clash; use `--on-conflict ignore|replace` if you must).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

interface ManifestTable {
  name: string;
  rows: number;
  files: string[];
  columns: string[];
  dependsOn: string[];
}
interface Manifest {
  version: number;
  date: string;
  tables: ManifestTable[];
}

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** SQL literal for a JSON value read from NDJSON. */
export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError(`cannot restore non-finite number ${value}`);
    return String(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  // Arrays/objects only appear if a JSON column was stored as an object; keep them as JSON text.
  return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
}

/** Parents before children. Cycles (self references) are fine: those are within one table. */
export function orderTables(tables: readonly ManifestTable[]): ManifestTable[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const done = new Set<string>();
  const out: ManifestTable[] = [];
  const visit = (t: ManifestTable, stack: Set<string>): void => {
    if (done.has(t.name) || stack.has(t.name)) return;
    stack.add(t.name);
    for (const dep of t.dependsOn) {
      const parent = byName.get(dep);
      if (parent) visit(parent, stack);
    }
    stack.delete(t.name);
    done.add(t.name);
    out.push(t);
  };
  for (const t of [...tables].sort((a, b) => a.name.localeCompare(b.name))) visit(t, new Set());
  return out;
}

export interface RestoreOptions {
  rowsPerInsert: number;
  insertsPerFile: number;
  onConflict: "fail" | "ignore" | "replace";
}

/** Build the restore files in memory: `[fileName, sql]`. Pure, so it is unit-testable. */
export function buildRestoreSql(
  manifest: Manifest,
  readNdjson: (file: string) => string,
  opts: RestoreOptions,
): Array<[string, string]> {
  const verb =
    opts.onConflict === "ignore"
      ? "INSERT OR IGNORE"
      : opts.onConflict === "replace"
        ? "INSERT OR REPLACE"
        : "INSERT";
  const files: Array<[string, string]> = [];
  let statements: string[] = [];
  let label = "";
  const flush = (): void => {
    if (statements.length === 0) return;
    const n = String(files.length + 1).padStart(4, "0");
    // Foreign keys are checked at the end of each file, so order inside a file is flexible.
    const sql = `PRAGMA defer_foreign_keys = on;\n${statements.join("\n")}\n`;
    files.push([`${n}-${label}.sql`, sql]);
    statements = [];
  };

  for (const table of orderTables(manifest.tables)) {
    const rows: Array<Record<string, unknown>> = [];
    for (const file of table.files) {
      for (const line of readNdjson(file).split("\n")) {
        if (line.trim()) rows.push(JSON.parse(line));
      }
    }
    if (rows.length !== table.rows) {
      throw new Error(
        `${table.name}: manifest says ${table.rows} rows but files hold ${rows.length}`,
      );
    }
    const columns = table.columns;
    const head = `${verb} INTO ${quoteIdent(table.name)} (${columns.map(quoteIdent).join(", ")}) VALUES`;
    for (let i = 0; i < rows.length; i += opts.rowsPerInsert) {
      const values = rows
        .slice(i, i + opts.rowsPerInsert)
        .map((r) => `(${columns.map((c) => sqlLiteral(r[c])).join(", ")})`);
      if (statements.length >= opts.insertsPerFile || (label && label !== table.name)) flush();
      label = table.name;
      statements.push(`${head}\n${values.join(",\n")};`);
    }
  }
  flush();
  return files;
}

function parseArgs(argv: string[]) {
  const args = { dir: "", out: "", rows: 40, onConflict: "fail" as RestoreOptions["onConflict"] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--out") args.out = argv[++i] ?? "";
    else if (a === "--rows") args.rows = Number(argv[++i]);
    else if (a === "--on-conflict") args.onConflict = argv[++i] as RestoreOptions["onConflict"];
    else if (!a.startsWith("--") && !args.dir) args.dir = a;
    else throw new Error(`unexpected argument "${a}"`);
  }
  if (!args.dir)
    throw new Error(
      "usage: restore-from-backup.ts <backup-dir> [--out dir] [--rows n] [--on-conflict fail|ignore|replace]",
    );
  if (!Number.isInteger(args.rows) || args.rows < 1 || args.rows > 100) {
    throw new Error(
      "--rows must be 1-100 (D1 allows 100 bound parameters, and we inline values: keep it small)",
    );
  }
  if (!["fail", "ignore", "replace"].includes(args.onConflict))
    throw new Error("bad --on-conflict");
  return args;
}

function main(argv: string[]): number {
  try {
    const args = parseArgs(argv);
    const dir = resolve(args.dir);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
    if (manifest.version !== 1) throw new Error(`unsupported manifest version ${manifest.version}`);
    // Manifest files are bucket keys (backups/<date>/<table>.ndjson); the downloaded folder only has their base names.
    const read = (key: string): string => readFileSync(join(dir, basename(key)), "utf8");
    const files = buildRestoreSql(manifest, read, {
      rowsPerInsert: args.rows,
      insertsPerFile: 25,
      onConflict: args.onConflict,
    });
    const out = resolve(args.out || join(dir, "restore-sql"));
    mkdirSync(out, { recursive: true });
    for (const [name, sql] of files) writeFileSync(join(out, name), sql);
    console.error(
      `Backup ${manifest.date}: wrote ${files.length} SQL file(s) for ${manifest.tables.length} tables to ${out}`,
    );
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
