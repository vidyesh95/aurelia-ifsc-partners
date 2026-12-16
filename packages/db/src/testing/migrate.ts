import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** `packages/db/migrations` */
export const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations");

const BREAKPOINT = "--> statement-breakpoint";

/** Migration SQL files in apply order: `NNNN_name.sql` (flat) or `NNNN_name/migration.sql`. */
export function listMigrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (name.endsWith(".sql")) files.push(full);
    else if (statSync(full).isDirectory()) {
      const nested = join(full, "migration.sql");
      try {
        if (statSync(nested).isFile()) files.push(nested);
      } catch {
        // not a drizzle migration folder (e.g. `meta/`)
      }
    }
  }
  return files;
}

export function splitMigration(sql: string): string[] {
  return sql
    .split(BREAKPOINT)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** The slice of D1 that `applyMigrations` needs (works with the shim and real D1). */
export interface MigrationTarget {
  prepare(sql: string): { run(): Promise<unknown> };
}

/** Runs every migration, in order, one statement at a time (works on any D1-like object). */
export async function applyMigrations(
  d1: MigrationTarget,
  dir: string = MIGRATIONS_DIR,
): Promise<string[]> {
  const applied: string[] = [];
  for (const file of listMigrationFiles(dir)) {
    for (const statement of splitMigration(readFileSync(file, "utf8"))) {
      await d1.prepare(statement).run();
    }
    applied.push(file);
  }
  return applied;
}
