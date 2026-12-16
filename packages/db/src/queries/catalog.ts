/** Products (what members buy) and the record of CSV imports. */
import { asc, desc, eq, sql } from "drizzle-orm";
import { auditStatement, runBatch, type Actor } from "../batch.ts";
import type { Db } from "../client.ts";
import { DbError } from "../errors.ts";
import { newId } from "../ids.ts";
import {
  IMPORT_KINDS,
  PRODUCT_KINDS,
  imports,
  products,
  type ImportRecord,
  type Product,
} from "../schema.ts";
import { assertNonNegativeInt, clampLimit, pickDefined } from "./util.ts";

// ---------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------

export interface ProductInput {
  kind: Product["kind"];
  name: string;
  /** Price in paise (ex-GST); `null` when the product has no fixed price. */
  pricePaise?: number | null;
  active?: boolean;
}

function validateProduct(input: Partial<ProductInput>): void {
  if (input.kind !== undefined && !PRODUCT_KINDS.includes(input.kind)) {
    throw new DbError("invalid", `Unknown product kind "${input.kind}"`);
  }
  if (input.name !== undefined && !input.name.trim()) {
    throw new DbError("invalid", "name is required");
  }
  if (input.pricePaise !== undefined && input.pricePaise !== null) {
    assertNonNegativeInt(input.pricePaise, "pricePaise");
  }
}

/** Active products only unless `includeInactive`, sorted by name (case-insensitive). */
export async function listProducts(
  db: Db,
  opts: { includeInactive?: boolean } = {},
): Promise<Product[]> {
  const q = db.select().from(products);
  return await (opts.includeInactive ? q : q.where(eq(products.active, true))).orderBy(
    sql`lower(${products.name})`,
    asc(products.id),
  );
}

export async function countProducts(db: Db): Promise<number> {
  const row = await db
    .select({ n: sql<number>`count(*)` })
    .from(products)
    .get();
  return Number(row?.n ?? 0);
}

export async function getProduct(db: Db, id: string): Promise<Product | null> {
  return (await db.select().from(products).where(eq(products.id, id)).get()) ?? null;
}

export async function createProduct(
  db: Db,
  input: ProductInput,
  opts: Actor,
): Promise<{ id: string }> {
  validateProduct(input);
  const id = newId();
  await runBatch(db, [
    db.insert(products).values({
      id,
      kind: input.kind,
      name: input.name.trim(),
      pricePaise: input.pricePaise ?? null,
      active: input.active ?? true,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "product.create",
      entity: "product",
      entityId: id,
      details: { name: input.name.trim(), kind: input.kind },
    }),
  ]);
  return { id };
}

/** Partial update (`undefined` fields are left alone; `pricePaise: null` clears the price). */
export async function updateProduct(
  db: Db,
  id: string,
  patch: Partial<ProductInput>,
  opts: Actor,
): Promise<Product> {
  validateProduct(patch);
  const current = await getProduct(db, id);
  if (!current) throw new DbError("not_found", `Product ${id} does not exist`);
  const set = pickDefined({ ...patch, name: patch.name?.trim() });
  if (Object.keys(set).length === 0) return current;
  await runBatch(db, [
    db.update(products).set(set).where(eq(products.id, id)),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "product.update",
      entity: "product",
      entityId: id,
      details: set,
    }),
  ]);
  return { ...current, ...set };
}

// ---------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------

export interface ImportRecordInput {
  kind: ImportRecord["kind"];
  filename?: string | null;
  rowCount: number;
  /** Extra facts for the audit log (counts, the importer-specific kind, ...). */
  details?: Record<string, unknown>;
}

/** One `imports` row per committed file plus an `import.commit` audit entry, atomically. */
export async function recordImport(
  db: Db,
  input: ImportRecordInput,
  opts: Actor,
): Promise<{ id: string }> {
  if (!IMPORT_KINDS.includes(input.kind)) {
    throw new DbError("invalid", `Unknown import kind "${input.kind}"`);
  }
  assertNonNegativeInt(input.rowCount, "rowCount");
  const id = newId();
  await runBatch(db, [
    db.insert(imports).values({
      id,
      kind: input.kind,
      filename: input.filename?.slice(0, 200) ?? null,
      rowCount: input.rowCount,
      createdBy: opts.actorId,
    }),
    auditStatement(db, {
      actorId: opts.actorId,
      action: "import.commit",
      entity: "import",
      entityId: id,
      details: { kind: input.kind, rows: input.rowCount, ...input.details },
    }),
  ]);
  return { id };
}

/** Newest first. `limit` is 1..100 (default 50). */
export async function listImports(
  db: Db,
  opts: { kind?: ImportRecord["kind"]; limit?: number } = {},
): Promise<ImportRecord[]> {
  const q = db.select().from(imports);
  return await (opts.kind ? q.where(eq(imports.kind, opts.kind)) : q)
    .orderBy(desc(imports.createdAt), desc(imports.id))
    .limit(clampLimit(opts.limit));
}
