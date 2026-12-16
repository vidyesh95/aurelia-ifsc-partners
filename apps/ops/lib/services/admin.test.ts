import {
  createContent,
  createProduct,
  getContent,
  getSettings,
  listBudgets,
  listInsights,
  upsertInsights,
} from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import { AuthError } from "../auth-core";
import { ServiceError, toErrorResult } from "../errors";
import { setup } from "../test-helpers";
import { saveBudgets, saveBusinessSettings, saveContent, triageInsight } from "./admin";

const base = {
  kind: "free",
  platform: "youtube",
  title: "Video",
  status: "idea",
} as const;

describe("saveContent ownership", () => {
  it("members edit only content they created or edit; partners and owners edit anything", async () => {
    const { db, ctxFor, ownerId, otherId } = await setup();
    const mine = await createContent(db, { ...base, creatorId: ownerId }, { actorId: null });
    const asEditor = await createContent(
      db,
      { ...base, creatorId: otherId, editorId: ownerId },
      { actorId: null },
    );
    const theirs = await createContent(db, { ...base, creatorId: otherId }, { actorId: null });
    const orphan = await createContent(db, { ...base }, { actorId: null });

    const member = ctxFor("member", ownerId);
    const edit = { ...base, title: "Renamed" };
    await saveContent(member, { ...edit, creatorId: ownerId }, mine.id);
    await saveContent(member, { ...edit, creatorId: otherId, editorId: ownerId }, asEditor.id);
    expect((await getContent(db, mine.id))!.title).toBe("Renamed");
    expect((await getContent(db, asEditor.id))!.title).toBe("Renamed");

    for (const id of [theirs.id, orphan.id]) {
      await expect(saveContent(member, edit, id)).rejects.toMatchObject({ status: 403 });
      expect((await getContent(db, id))!.title).toBe("Video");
    }
    for (const role of ["partner", "owner"] as const) {
      await saveContent(ctxFor(role, ownerId), { ...edit, title: role }, theirs.id);
      expect((await getContent(db, theirs.id))!.title).toBe(role);
    }
  });

  it("members cannot reassign creator, editor or product", async () => {
    const { db, ctxFor, ctx, ownerId, otherId } = await setup();
    const product = await createProduct(
      db,
      { kind: "course", name: "Course", pricePaise: 100 },
      { actorId: null },
    );
    const item = await createContent(
      db,
      { ...base, creatorId: ownerId, productId: product.id },
      { actorId: null },
    );
    const member = ctxFor("member", ownerId);
    const same = { ...base, creatorId: ownerId, productId: product.id };

    await saveContent(member, { ...same, title: "ok" }, item.id);
    const attempts: Array<[string, Record<string, string>]> = [
      ["creatorId", { ...same, creatorId: otherId }],
      ["editorId", { ...same, editorId: ownerId }],
      ["productId", { ...same, productId: "" }],
    ];
    for (const [field, raw] of attempts) {
      const clean = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ""));
      const err = await saveContent(member, clean, item.id).catch(toErrorResult);
      expect(err, field).toMatchObject({
        status: 403,
        fieldErrors: { [field]: expect.any(Array) },
      });
    }
    const stored = (await getContent(db, item.id))!;
    expect(stored).toMatchObject({ creatorId: ownerId, editorId: null, productId: product.id });

    // A partner can.
    await saveContent(ctx, { ...same, creatorId: otherId }, item.id);
    expect((await getContent(db, item.id))!.creatorId).toBe(otherId);
  });

  it("a member adding content is recorded as its creator; cannot add it as someone else", async () => {
    const { db, ctxFor, ownerId, otherId } = await setup();
    const member = ctxFor("member", ownerId);
    const { id } = await saveContent(member, base);
    expect((await getContent(db, id))!.creatorId).toBe(ownerId);
    await expect(saveContent(member, { ...base, creatorId: otherId })).rejects.toBeInstanceOf(
      ServiceError,
    );
    await expect(saveContent(member, { ...base, editorId: otherId })).rejects.toBeInstanceOf(
      ServiceError,
    );
    // Partners may set any creator.
    const made = await saveContent(ctxFor("partner", ownerId), { ...base, creatorId: otherId });
    expect((await getContent(db, made.id))!.creatorId).toBe(otherId);
  });

  it("viewers cannot write; a missing item is a 404", async () => {
    const { ctxFor, ctx } = await setup();
    await expect(saveContent(ctxFor("viewer"), base)).rejects.toBeInstanceOf(AuthError);
    await expect(saveContent(ctx, base, "missing")).rejects.toMatchObject({ status: 404 });
  });
});

describe("triageInsight audience", () => {
  const draft = (key: string, ruleId: string) => ({
    ruleId,
    severity: "warn" as const,
    title: key,
    body: "b",
    metrics: { cash: 123 },
    dedupeKey: key,
  });

  async function seed() {
    const ctxs = await setup();
    await upsertInsights(
      ctxs.db,
      [draft("c", "compliance_due_soon"), draft("r", "runway_low")],
      "rule",
    );
    await upsertInsights(ctxs.db, [draft("a", "compliance_due_soon")], "ai");
    const all = await listInsights(ctxs.db);
    const id = (key: string) => all.find((i) => i.dedupeKey === key)!.id;
    return { ...ctxs, id };
  }

  it("members can triage team-visible insights only", async () => {
    const { db, ctxFor, id } = await seed();
    const member = ctxFor("member");
    await triageInsight(member, { insightId: id("c"), status: "acked" });
    expect((await listInsights(db)).find((i) => i.dedupeKey === "c")!.status).toBe("acked");
    for (const key of ["r", "a"]) {
      await expect(
        triageInsight(member, { insightId: id(key), status: "dismissed" }),
      ).rejects.toMatchObject({ status: 403 });
      expect((await listInsights(db)).find((i) => i.dedupeKey === key)!.status).toBe("new");
    }
    await expect(
      triageInsight(member, { insightId: "missing", status: "acked" }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("partners can triage everything; viewers nothing", async () => {
    const { db, ctxFor, id } = await seed();
    for (const key of ["c", "r", "a"]) {
      await triageInsight(ctxFor("partner"), { insightId: id(key), status: "actioned" });
    }
    expect((await listInsights(db)).every((i) => i.status === "actioned")).toBe(true);
    await expect(
      triageInsight(ctxFor("viewer"), { insightId: id("c"), status: "acked" }),
    ).rejects.toBeInstanceOf(AuthError);
  });
});

describe("saveBusinessSettings", () => {
  const form = {
    businessName: "Aurelia",
    gstRegistered: "on",
    gstin: "27AAPFU0939F1ZV",
    homeStateCode: "27",
    gstFiling: "monthly",
  };

  it("saves every field in one validated write", async () => {
    const { db, ctx, d1 } = await setup();
    d1.resetQueryCount();
    await saveBusinessSettings(ctx, form);
    expect(d1.queryCount).toBeLessThanOrEqual(4); // one batch (upsert + audit) + the read-back
    expect(await getSettings(db)).toMatchObject({
      businessName: "Aurelia",
      gstRegistered: true,
      gstin: "27AAPFU0939F1ZV",
      homeStateCode: "27",
    });
  });

  it("saves nothing when any field is invalid", async () => {
    const { db, ctx } = await setup();
    const before = await getSettings(db);
    const err = await saveBusinessSettings(ctx, { ...form, gstin: "NOT-A-GSTIN" }).catch(
      toErrorResult,
    );
    expect(err).toMatchObject({ status: 400, fieldErrors: { gstin: expect.any(Array) } });
    expect(await getSettings(db)).toEqual(before);
    await expect(saveBusinessSettings(ctx, { ...form, gstin: "" })).rejects.toMatchObject({
      status: 400,
    });
    expect(await getSettings(db)).toEqual(before);
  });

  it("requires partner", async () => {
    const { ctxFor } = await setup();
    await expect(saveBusinessSettings(ctxFor("member"), form)).rejects.toBeInstanceOf(AuthError);
  });
});

describe("saveBudgets", () => {
  it("writes all cells in a single batch", async () => {
    const { db, ctx, d1 } = await setup();
    const cells: Record<string, string> = {};
    for (const m of ["2026-04", "2026-05", "2026-06", "2026-07"]) {
      for (const code of ["5100", "5110", "5200"]) cells[`b|${m}|${code}`] = "1500.50";
    }
    cells["b|2026-08|5100"] = "  ";
    d1.resetQueryCount();
    expect(await saveBudgets(ctx, "2026-27", cells)).toBe(12);
    expect(d1.queryCount).toBeLessThanOrEqual(5); // account lookup + batch (insert + audit)
    const stored = await listBudgets(db, ["2026-04", "2026-05", "2026-06", "2026-07"]);
    expect(stored).toHaveLength(12);
    expect(stored[0]!.amount).toBe(150_050);
  });

  it("rejects months outside the FY, bad amounts and unknown accounts without writing", async () => {
    const { db, ctx } = await setup();
    await expect(saveBudgets(ctx, "2026-27", { "b|2027-04|5100": "1" })).rejects.toMatchObject({
      status: 400,
    });
    await expect(saveBudgets(ctx, "2026-27", { "b|2026-04|5100": "abc" })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      saveBudgets(ctx, "2026-27", { "b|2026-04|5100": "5", "b|2026-04|9999": "5" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await listBudgets(db, ["2026-04"])).toHaveLength(0);
  });

  it("requires partner", async () => {
    const { ctxFor } = await setup();
    await expect(saveBudgets(ctxFor("member"), "2026-27", {})).rejects.toBeInstanceOf(AuthError);
  });
});
