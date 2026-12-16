import { defineConfig } from "drizzle-kit";

// Flat layout: `migrations/NNNN_name.sql` (+ `meta/` journal for drizzle-kit only).
// `cf d1 migrations apply --dir packages/db/migrations` picks up `<dir>/*.sql` by default,
// so no `--pattern` is needed.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./migrations",
});
