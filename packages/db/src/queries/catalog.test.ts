import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { DbError } from "../errors.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import {
  countProducts,
  createProduct,
  getProduct,
  listImports,
  listProducts,
  recordImport,
  updateProduct,
} from "./catalog.ts";

let db: Db;
let d1: TestD1;
const actor = { actorId: null };

async function audit(action: string): Promise<Array<{ entity_id: string; details: string }>> {
  return (
    await d1
      .prepare("select entity_id, details from audit_log where action = ? order by at, id")
      .bind(action)
      .all()
  ).results as Array<{ entity_id: string; details: string }>;
}

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
});

describe("products", () => {
  it("creates with defaults, trims the name and audits", async () => {
    const { id } = await createProduct(
      db,
      { kind: "plan", name: "  Pro Monthly ", pricePaise: 49_900 },
      actor,
    );
    expect(await getProduct(db, id)).toMatchObject({
      kind: "plan",
      name: "Pro Monthly",
      pricePaise: 49_900,
      active: true,
    });
    const rows = await audit("product.create");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entity_id).toBe(id);
  });

  it("lists active products by name; includeInactive shows the rest", async () => {
    await createProduct(db, { kind: "course", name: "beta" }, actor);
    await createProduct(db, { kind: "course", name: "Alpha" }, actor);
    const { id } = await createProduct(db, { kind: "other", name: "Gamma", active: false }, actor);
    expect((await listProducts(db)).map((p) => p.name)).toEqual(["Alpha", "beta"]);
    expect((await listProducts(db, { includeInactive: true })).map((p) => p.name)).toEqual([
      "Alpha",
      "beta",
      "Gamma",
    ]);
    expect(await countProducts(db)).toBe(3);
    expect((await getProduct(db, id))?.active).toBe(false);
  });

  it("updates only the given fields, clears the price with null, and audits", async () => {
    const { id } = await createProduct(
      db,
      { kind: "plan", name: "Pro", pricePaise: 100_00 },
      actor,
    );
    const renamed = await updateProduct(db, id, { name: " Pro Plus " }, actor);
    expect(renamed).toMatchObject({ name: "Pro Plus", pricePaise: 100_00, kind: "plan" });
    const cleared = await updateProduct(db, id, { pricePaise: null, active: false }, actor);
    expect(cleared).toMatchObject({ pricePaise: null, active: false, name: "Pro Plus" });
    expect(await getProduct(db, id)).toMatchObject({ pricePaise: null, active: false });
    const rows = await audit("product.update");
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[1]!.details)).toMatchObject({ active: false, pricePaise: null });
  });

  it("an empty patch writes nothing", async () => {
    const { id } = await createProduct(db, { kind: "plan", name: "Pro" }, actor);
    await updateProduct(db, id, {}, actor);
    expect(await audit("product.update")).toHaveLength(0);
  });

  it("rejects bad input and unknown ids with DbError", async () => {
    await expect(createProduct(db, { kind: "plan", name: "  " }, actor)).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(
      createProduct(db, { kind: "nope" as never, name: "x" }, actor),
    ).rejects.toBeInstanceOf(DbError);
    await expect(
      createProduct(db, { kind: "plan", name: "x", pricePaise: -1 }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      createProduct(db, { kind: "plan", name: "x", pricePaise: 10.5 }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(updateProduct(db, "missing", { name: "x" }, actor)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("imports", () => {
  it("records an import with an audit entry and lists newest first", async () => {
    const a = await recordImport(
      db,
      { kind: "bank", filename: "jan.csv", rowCount: 12, details: { created: 10 } },
      actor,
    );
    await d1.exec("update imports set created_at = '2026-01-01T00:00:00.000Z'");
    const b = await recordImport(db, { kind: "razorpay", rowCount: 3 }, actor);

    const all = await listImports(db);
    expect(all.map((r) => r.id)).toEqual([b.id, a.id]);
    expect(all[1]).toMatchObject({ kind: "bank", filename: "jan.csv", rowCount: 12 });
    expect(all[0]).toMatchObject({ kind: "razorpay", filename: null });
    expect((await listImports(db, { kind: "bank" })).map((r) => r.id)).toEqual([a.id]);
    expect(await listImports(db, { limit: 1 })).toHaveLength(1);

    const rows = await audit("import.commit");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.entity_id).toBe(a.id);
    expect(JSON.parse(rows[0]!.details)).toEqual({ kind: "bank", rows: 12, created: 10 });
  });

  it("truncates long filenames and rejects invalid input", async () => {
    const { id } = await recordImport(
      db,
      { kind: "youtube", filename: "x".repeat(500), rowCount: 0 },
      actor,
    );
    expect((await listImports(db))[0]).toMatchObject({ id });
    expect((await listImports(db))[0]!.filename).toHaveLength(200);
    await expect(
      recordImport(db, { kind: "wat" as never, rowCount: 1 }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(recordImport(db, { kind: "bank", rowCount: -1 }, actor)).rejects.toMatchObject({
      code: "invalid",
    });
  });
});
