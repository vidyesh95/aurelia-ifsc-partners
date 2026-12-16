import { getLedgerLines, listContent, listContentWithMetrics, schema } from "@aurelia/db";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { AuthError } from "../auth-core";
import { ServiceError } from "../errors";
import { toWire } from "../import-wire";
import { setup } from "../test-helpers";
import {
  buildImportPlan,
  commitImport,
  commitImportSlice,
  IMPORT_SLICE,
  STUDIO_SLICE,
  type ImportKind,
  type ImportPlan,
} from "./imports";

/** What the wizard does: send the previewed rows back, one slice at a time. */
async function commitInSlices(
  ctx: Parameters<typeof commitImportSlice>[0],
  plan: ImportPlan,
  size: number,
  options: Parameters<typeof commitImportSlice>[1]["options"] = {},
  onSlice?: () => void,
) {
  const rows = plan.rows.filter((r) => r.status === "new");
  let created = 0;
  let duplicates = 0;
  for (let at = 0; at < rows.length; at += size) {
    onSlice?.();
    const r = await commitImportSlice(ctx, {
      kind: plan.kind as ImportKind,
      rows: rows.slice(at, at + size).map(toWire),
      options,
      ...(at === 0 ? { first: { filename: "f.csv", rowCount: plan.counts.rows } } : {}),
    });
    created += r.created;
    duplicates += r.duplicates;
  }
  return { created, duplicates };
}

const BANK = `Date,Narration,Debit,Credit
10/11/2026,CLOUDFLARE HOSTING,1180.00,
11/11/2026,RAZORPAY SETTLEMENT,,2500.00
`;
const RZP = `settlement_id,amount,settled_at\nsetl_AAA111,1500.00,2026-11-12\nsetl_BBB222,200.00,2026-11-13\n`;

describe("bank import", () => {
  it("previews, posts balanced entries and flags duplicates on re-import", async () => {
    const { db, ctx } = await setup();
    const plan = await buildImportPlan(ctx, "bank", BANK);
    expect(plan.counts).toMatchObject({ rows: 2, toCreate: 2, duplicates: 0 });
    expect(plan.rows[0]).toMatchObject({ account: "5110", direction: "debit" });

    const r = await commitImport(ctx, "bank", BANK, { accountOverrides: { 0: "5100" } });
    expect(r.created).toBe(2);
    const lines = await getLedgerLines(db);
    expect(lines.filter((l) => l.accountCode === "5100").reduce((a, l) => a + l.debit, 0)).toBe(
      118_000,
    );
    expect(lines.reduce((a, l) => a + l.debit, 0)).toBe(lines.reduce((a, l) => a + l.credit, 0));

    const again = await buildImportPlan(ctx, "bank", BANK);
    expect(again.counts).toMatchObject({ toCreate: 0, duplicates: 2 });
    const second = await commitImport(ctx, "bank", BANK);
    expect(second.created).toBe(0);
    expect(await getLedgerLines(db)).toHaveLength(lines.length);
  });

  it("skips rows the user marks as skip", async () => {
    const { ctx } = await setup();
    const r = await commitImport(ctx, "bank", BANK, { accountOverrides: { 0: "skip" } });
    expect(r.created).toBe(1);
  });

  it("commits in windows without double counting", async () => {
    const { db, ctx } = await setup();
    const a = await commitImport(ctx, "bank", BANK, { window: { offset: 0, limit: 1 } });
    const b = await commitImport(ctx, "bank", BANK, { window: { offset: 1, limit: 1 } });
    expect(a.created + b.created).toBe(2);
    expect((await getLedgerLines(db)).length).toBe(4);
  });

  it("rejects an unusable account", async () => {
    const { ctx } = await setup();
    await expect(
      commitImport(ctx, "bank", BANK, { accountOverrides: { 0: "9999" } }),
    ).rejects.toBeInstanceOf(ServiceError);
  });
});

describe("bank import to per-member accounts", () => {
  const CSV = `Date,Narration,Debit,Credit
10/11/2026,UPI Partner B personal transfer,5000.00,
11/11/2026,Capital from founder,,20000.00
12/11/2026,Starbucks coffee,150.00,
`;

  it("suggests 3100 drawings (with the member) for a debit to a named partner, not 5900", async () => {
    const { ctx, otherId } = await setup();
    const plan = await buildImportPlan(ctx, "bank", CSV);
    expect(plan.rows[0]).toMatchObject({ account: "3100", memberId: otherId, direction: "debit" });
    // "coffee" is not a "fee": falls through to other expenses.
    expect(plan.rows[2]).toMatchObject({ account: "5900", memberId: null });
    // A credit is never auto-assigned to a member.
    expect(plan.rows[1]).toMatchObject({ account: "4900", memberId: null });
  });

  it("posts the member on the per-member line and balances against bank", async () => {
    const { db, ctx, otherId, ownerId } = await setup();
    const plan = await buildImportPlan(ctx, "bank", CSV);
    // The user re-points the credit row to 3000 capital for the owner.
    plan.rows[1] = { ...plan.rows[1]!, account: "3000", memberId: ownerId };
    const r = await commitInSlices(ctx, plan, IMPORT_SLICE);
    expect(r.created).toBe(3);
    const lines = await getLedgerLines(db);
    const drawings = lines.find((l) => l.accountCode === "3100")!;
    expect(drawings).toMatchObject({ debit: 500_000, memberId: otherId });
    const capital = lines.find((l) => l.accountCode === "3000")!;
    expect(capital).toMatchObject({ credit: 2_000_000, memberId: ownerId });
    expect(lines.reduce((a, l) => a + l.debit, 0)).toBe(lines.reduce((a, l) => a + l.credit, 0));
  });

  it("refuses a per-member account without a member, or with a non-member id", async () => {
    const { ctx } = await setup();
    const plan = await buildImportPlan(ctx, "bank", CSV);
    const row = toWire({ ...plan.rows[2]!, account: "3100", memberId: null });
    await expect(commitImportSlice(ctx, { kind: "bank", rows: [row] })).rejects.toMatchObject({
      status: 400,
      fieldErrors: { memberId: expect.any(Array) },
    });
    await expect(
      commitImportSlice(ctx, { kind: "bank", rows: [{ ...row, memberId: "not-a-member" }] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("ignores a member on an account that is not per-member", async () => {
    const { db, ctx, otherId } = await setup();
    const plan = await buildImportPlan(ctx, "bank", CSV);
    const row = toWire({ ...plan.rows[2]!, account: "5900", memberId: otherId });
    await commitImportSlice(ctx, { kind: "bank", rows: [row] });
    expect((await getLedgerLines(db)).every((l) => l.memberId === null)).toBe(true);
  });
});

describe("slice commits (rows travel as JSON, not the CSV)", () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => `10/11/2026,Vendor ${i},${10 + i}.00,`).join("\n");
  const csv = (n: number) => `Date,Narration,Debit,Credit\n${rows(n)}\n`;

  it("commits a 20-row file in slices, then reports every row as a duplicate", async () => {
    const { db, ctx } = await setup();
    const plan = await buildImportPlan(ctx, "bank", csv(20));
    const first = await commitInSlices(ctx, plan, IMPORT_SLICE);
    expect(first).toEqual({ created: 20, duplicates: 0 });
    expect((await getLedgerLines(db)).length).toBe(40);
    const again = await commitInSlices(ctx, plan, IMPORT_SLICE);
    expect(again).toEqual({ created: 0, duplicates: 20 });
    expect((await getLedgerLines(db)).length).toBe(40);
    // One import record for the file, written with the first slice only.
    expect(await db.select().from(schema.imports)).toHaveLength(2); // two runs, one record each
  });

  it("keeps identical rows distinct by occurrence", async () => {
    const { db, ctx } = await setup();
    const dup = "Date,Narration,Debit,Credit\n10/11/2026,Same,10.00,\n10/11/2026,Same,10.00,\n";
    const plan = await buildImportPlan(ctx, "bank", dup);
    expect(plan.rows.map((r) => r.occurrence)).toEqual([1, 2]);
    expect((await commitInSlices(ctx, plan, 1)).created).toBe(2);
    expect(await getLedgerLines(db)).toHaveLength(4);
  });

  it("stays under the 50-query budget for a full ledger slice", async () => {
    const { ctx, d1 } = await setup();
    const plan = await buildImportPlan(ctx, "bank", csv(IMPORT_SLICE * 3));
    let worst = 0;
    await commitInSlices(ctx, plan, IMPORT_SLICE, {}, () => d1.resetQueryCount());
    // resetQueryCount runs before each slice; measure each explicitly as well.
    const plan2 = await buildImportPlan(
      ctx,
      "bank",
      csv(IMPORT_SLICE * 3).replace(/Vendor/g, "Shop"),
    );
    const wire = plan2.rows.map(toWire);
    for (let at = 0; at < wire.length; at += IMPORT_SLICE) {
      d1.resetQueryCount();
      await commitImportSlice(ctx, { kind: "bank", rows: wire.slice(at, at + IMPORT_SLICE) });
      worst = Math.max(worst, d1.queryCount);
    }
    expect(worst, "queries per slice").toBeLessThanOrEqual(50);
  });

  it("re-validates: oversize slice, bad account, bank account, bad numbers, bad dates", async () => {
    const { ctx } = await setup();
    const plan = await buildImportPlan(ctx, "bank", csv(IMPORT_SLICE + 1));
    const wire = plan.rows.map(toWire);
    await expect(commitImportSlice(ctx, { kind: "bank", rows: wire })).rejects.toThrow(/at most/);
    await expect(commitImportSlice(ctx, { kind: "bank", rows: [] })).rejects.toThrow(/No rows/);
    const one = wire[0]!;
    for (const bad of [
      { ...one, account: "9999" },
      { ...one, account: "1000" },
      { ...one, amount: -5 },
      { ...one, amount: 0 },
      { ...one, amount: 1.5 },
      { ...one, date: "2026-13-45" },
      { ...one, date: "" },
      { ...one, direction: undefined },
    ]) {
      await expect(commitImportSlice(ctx, { kind: "bank", rows: [bad] })).rejects.toBeInstanceOf(
        ServiceError,
      );
    }
    await expect(commitImportSlice(ctx, { kind: "bank", rows: "nope" })).rejects.toBeInstanceOf(
      ServiceError,
    );
  });

  it("never trusts a browser-supplied ref or adsense date", async () => {
    const { db, ctx } = await setup();
    const row = {
      line: 2,
      date: "1999-01-01",
      description: "x",
      amount: 100_000,
      month: "2026-02",
      ref: "evil:ref",
    };
    const r = await commitImportSlice(ctx, { kind: "adsense", rows: [row] });
    expect(r.created).toBe(1);
    const [entry] = await db.select().from(schema.journalEntries);
    expect(entry).toMatchObject({ externalRef: "youtube:2026-02", date: "2026-02-28" });
  });

  it("denies below partner", async () => {
    const { ctxFor } = await setup();
    await expect(
      commitImportSlice(ctxFor("member"), { kind: "bank", rows: [{}] }),
    ).rejects.toBeInstanceOf(AuthError);
  });
});

describe("studio import", () => {
  const studio = (n: number, prefix = "vid") => {
    const body = Array.from(
      { length: n },
      (_, i) => `${prefix}${i},Video ${i},${100 + i},1.5,+${i % 3}`,
    ).join("\n");
    return `Content,Video title,Views,Watch time (hours),Subscribers\n${body}\n`;
  };
  const options = { studioDate: "2026-11-15", createMissingVideos: true } as const;

  it("creates missing videos in bulk and writes metrics, slice by slice, within 50 queries", async () => {
    const { db, ctx, d1 } = await setup();
    const n = STUDIO_SLICE * 2 + 20; // 120 rows -> 3 requests
    const plan = await buildImportPlan(ctx, "studio", studio(n), options);
    expect(plan.counts).toMatchObject({ rows: n, toCreate: n });
    const wire = plan.rows.map(toWire);

    let worst = 0;
    let requests = 0;
    for (let at = 0; at < wire.length; at += STUDIO_SLICE) {
      d1.resetQueryCount();
      const r = await commitImportSlice(ctx, {
        kind: "studio",
        rows: wire.slice(at, at + STUDIO_SLICE),
        options,
        ...(at === 0 ? { first: { filename: "studio.csv", rowCount: n } } : {}),
      });
      worst = Math.max(worst, d1.queryCount);
      requests++;
      expect(r.videosCreated).toBe(Math.min(STUDIO_SLICE, n - at));
    }
    expect(requests).toBe(3);
    expect(worst, "queries per studio slice").toBeLessThanOrEqual(50);

    expect(await listContent(db, { limit: 500 })).toHaveLength(n);
    const withMetrics = await listContentWithMetrics(db, {
      start: "2026-11-01",
      end: "2026-11-30",
    });
    expect(withMetrics.reduce((a, c) => a + c.views, 0)).toBe(
      Array.from({ length: n }, (_, i) => 100 + i).reduce((a, b) => a + b, 0),
    );
  });

  it("matches existing videos, skips unknown ones without the create option, and is repeatable", async () => {
    const { db, ctx } = await setup();
    await commitImportSlice(ctx, {
      kind: "studio",
      rows: (await buildImportPlan(ctx, "studio", studio(2), options)).rows.map(toWire),
      options,
    });
    // Same file again, but a third unknown video and no permission to create it.
    const plan = await buildImportPlan(ctx, "studio", studio(3), { studioDate: "2026-11-15" });
    expect(plan.rows.map((r) => r.status)).toEqual(["new", "new", "unmatched"]);
    const r = await commitInSlices(ctx, plan, STUDIO_SLICE, { studioDate: "2026-11-15" });
    expect(r.created).toBe(2);
    expect(await listContent(db, {})).toHaveLength(2);
    // Sending the unmatched row anyway is skipped, not created.
    const all = plan.rows.map(toWire);
    const sent = await commitImportSlice(ctx, {
      kind: "studio",
      rows: all,
      options: { studioDate: "2026-11-15" },
    });
    expect(sent.skipped).toBe(1);
    expect(await listContent(db, {})).toHaveLength(2);
  });

  it("does not overwrite site clicks stored for a video and date", async () => {
    const { db, ctx } = await setup();
    const plan = await buildImportPlan(ctx, "studio", studio(1), options);
    await commitImportSlice(ctx, { kind: "studio", rows: plan.rows.map(toWire), options });
    const [item] = await listContent(db, {});
    await db
      .update(schema.contentMetricsDaily)
      .set({ siteClicks: 9 })
      .where(
        and(
          eq(schema.contentMetricsDaily.contentId, item!.id),
          eq(schema.contentMetricsDaily.date, "2026-11-15"),
        ),
      );
    const again = await buildImportPlan(ctx, "studio", studio(1).replace("100", "555"), options);
    await commitImportSlice(ctx, { kind: "studio", rows: again.rows.map(toWire), options });
    const [row] = await db.select().from(schema.contentMetricsDaily);
    expect(row).toMatchObject({ views: 555, siteClicks: 9 });
  });

  it("needs a date when the file has none, and caps a slice at STUDIO_SLICE", async () => {
    const { ctx } = await setup();
    const plan = await buildImportPlan(ctx, "studio", studio(1), { createMissingVideos: true });
    expect(plan.needsDate).toBe(true);
    await expect(
      commitImportSlice(ctx, { kind: "studio", rows: plan.rows.map(toWire) }),
    ).rejects.toMatchObject({ fieldErrors: { studioDate: expect.any(Array) } });
    const big = (await buildImportPlan(ctx, "studio", studio(STUDIO_SLICE + 1), options)).rows;
    await expect(
      commitImportSlice(ctx, { kind: "studio", rows: big.map(toWire), options }),
    ).rejects.toThrow(/at most/);
  });
});

describe("razorpay import", () => {
  it("posts settlements with externalRef razorpay:settlement:<id> and dedupes", async () => {
    const { ctx } = await setup();
    const dry = await buildImportPlan(ctx, "razorpay", RZP);
    expect(dry.rows.map((r) => r.ref)).toEqual([
      "razorpay:settlement:setl_AAA111",
      "razorpay:settlement:setl_BBB222",
    ]);
    expect((await commitImport(ctx, "razorpay", RZP)).created).toBe(2);
    expect((await buildImportPlan(ctx, "razorpay", RZP)).counts.duplicates).toBe(2);
  });
});

describe("adsense import", () => {
  it("posts monthly earnings to 4100 with youtube:<month> refs", async () => {
    const { db, ctx } = await setup();
    const csv = "Month,Estimated revenue (INR)\nNov 2026,1000.00\n";
    expect((await commitImport(ctx, "adsense", csv)).created).toBe(1);
    const lines = await getLedgerLines(db);
    expect(lines.find((l) => l.accountCode === "4100")?.credit).toBe(100_000);
    expect((await buildImportPlan(ctx, "adsense", csv)).counts.duplicates).toBe(1);
  });
});

describe("limits and roles", () => {
  it("denies below partner", async () => {
    const { ctxFor } = await setup();
    await expect(buildImportPlan(ctxFor("member"), "bank", BANK)).rejects.toBeInstanceOf(AuthError);
  });
  it("rejects files over the row limit", async () => {
    const { ctx } = await setup();
    const rows = Array.from({ length: 2001 }, (_, i) => `2026-11-10,N${i},1,`).join("\n");
    await expect(
      buildImportPlan(ctx, "bank", `Date,Narration,Debit,Credit\n${rows}`),
    ).rejects.toThrow(/2000 per import/);
  });
});
