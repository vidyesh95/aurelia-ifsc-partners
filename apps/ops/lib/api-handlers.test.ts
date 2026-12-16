import { getLedgerLines, listIdeas, listInsights, listWorkLogs } from "@aurelia/db";
import { describe, expect, it } from "vite-plus/test";
import {
  getAccounts,
  getKpis,
  getMe,
  getMembers,
  getPnl,
  getTasks,
  postCapital,
  postDrawing,
  postExpense,
  postIdea,
  postIncome,
  postInsight,
  parseImportQuery,
  postRazorpayImport,
  postWorkLog,
  slug,
} from "./api-handlers";
import { AuthError } from "./auth-core";
import { toErrorResult } from "./errors";
import { IMPORT_SLICE } from "./services/imports";
import { setup } from "./test-helpers";

describe("read endpoints", () => {
  it("/api/me returns exactly id, name, email, role", async () => {
    const { ctx } = await setup();
    expect(Object.keys(getMe(ctx).body as object).sort()).toEqual(["email", "id", "name", "role"]);
  });
  it("/api/accounts lists active accounts as {code,name,type,group}", async () => {
    const { ctx } = await setup({ role: "viewer" });
    const body = (await getAccounts(ctx)).body as Array<Record<string, string>>;
    expect(body.length).toBeGreaterThan(10);
    expect(Object.keys(body[0]!).sort()).toEqual(["code", "group", "name", "type"]);
  });
  it("/api/members lists id,name,role,type and adds email only for owners", async () => {
    const { ctxFor } = await setup();
    for (const role of ["viewer", "member", "partner"] as const) {
      const body = (await getMembers(ctxFor(role))).body as Array<Record<string, string>>;
      expect(body).toHaveLength(2);
      expect(Object.keys(body[0]!).sort()).toEqual(["id", "name", "role", "type"]);
      expect(JSON.stringify(body)).not.toContain("@example.com");
    }
    const owner = (await getMembers(ctxFor("owner"))).body as Array<Record<string, string>>;
    expect(Object.keys(owner[0]!).sort()).toEqual(["email", "id", "name", "role", "type"]);
  });
  it("/api/reports/pnl has months, totals and byAccount", async () => {
    const { ctx } = await setup();
    await postExpense(ctx, {
      date: "2026-11-10",
      amountRupees: "1000",
      expenseAccount: "5100",
      memo: "x",
    });
    await postIncome(ctx, {
      date: "2026-11-11",
      amountRupees: "3000",
      revenueAccount: "4100",
      memo: "y",
    });
    const body = (await getPnl(ctx, "2026-27")).body as {
      fy: string;
      months: unknown[];
      totals: Record<string, number>;
      byAccount: unknown[];
    };
    expect(body.fy).toBe("2026-27");
    expect(body.months).toHaveLength(12);
    expect(body.totals).toMatchObject({ income: 300_000, expenses: 100_000, net: 200_000 });
    expect(body.byAccount.length).toBe(2);
  });
  it("rejects a malformed fy with 400 and denies roles below partner", async () => {
    const { ctx, ctxFor } = await setup();
    await expect(getPnl(ctx, "26")).rejects.toMatchObject({ status: 400 });
    await expect(getPnl(ctxFor("member"), null)).rejects.toBeInstanceOf(AuthError);
    await expect(getKpis(ctxFor("viewer"))).rejects.toBeInstanceOf(AuthError);
  });
  it("/api/tasks filters by assignee and requires member", async () => {
    const { ctx, ctxFor } = await setup();
    await expect(getTasks(ctxFor("viewer"), new URLSearchParams())).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(getTasks(ctx, new URLSearchParams("status=nope"))).rejects.toMatchObject({
      status: 400,
    });
    expect((await getTasks(ctx, new URLSearchParams("assignee=me"))).body).toEqual([]);
  });
});

describe("write endpoints", () => {
  it("POST expense returns 201 then 200 created:false for the same externalRef", async () => {
    const { ctx } = await setup();
    const body = {
      amountRupees: "10",
      expenseAccount: "5100",
      memo: "x",
      date: "2026-11-10",
      externalRef: "cli:1",
    };
    const a = await postExpense(ctx, body);
    const b = await postExpense(ctx, body);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect((b.body as { created: boolean }).created).toBe(false);
  });
  it("POST capital and drawing: 201 then 200 created:false, keyed on externalRef, partner only", async () => {
    const { db, ctx, ctxFor, otherId } = await setup();
    const body = {
      memberEmail: "partner.b@example.com",
      amountRupees: "1000",
      memo: "CLI",
      externalRef: "cli:cap:1",
      date: "2026-11-10",
    };
    const a = await postCapital(ctx, body);
    const b = await postCapital(ctx, body);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(a.body).toMatchObject({ created: true });
    expect(b.body).toEqual({ entryId: (a.body as { entryId: string }).entryId, created: false });

    const d1 = await postDrawing(ctx, { ...body, externalRef: "cli:draw:1" });
    const d2 = await postDrawing(ctx, { ...body, externalRef: "cli:draw:1" });
    expect([d1.status, d2.status]).toEqual([201, 200]);
    expect((d2.body as { created: boolean }).created).toBe(false);
    const lines = await getLedgerLines(db);
    expect(lines.filter((l) => l.accountCode === "3100")).toHaveLength(1);
    expect(lines.find((l) => l.accountCode === "3100")?.memberId).toBe(otherId);

    for (const role of ["viewer", "member"] as const) {
      await expect(postCapital(ctxFor(role), body)).rejects.toBeInstanceOf(AuthError);
      await expect(postDrawing(ctxFor(role), body)).rejects.toBeInstanceOf(AuthError);
    }
    await expect(
      postDrawing(ctx, { ...body, memberEmail: "ghost@example.com" }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("POST work-logs logs for the authenticated member", async () => {
    const { db, ctxFor, ownerId } = await setup();
    const r = await postWorkLog(ctxFor("member"), {
      minutes: 90,
      note: "Edited video",
      date: "2026-11-10",
    });
    expect(r.status).toBe(201);
    const logs = await listWorkLogs(db, { start: "2026-11-01", end: "2026-11-30" });
    expect(logs[0]).toMatchObject({ memberId: ownerId, minutes: 90 });
    await expect(postWorkLog(ctxFor("viewer"), { minutes: 5, note: "x" })).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(postWorkLog(ctxFor("member"), { minutes: 0, note: "x" })).rejects.toMatchObject({
      name: "ZodError",
    });
  });
  it("dry-run razorpay import writes nothing", async () => {
    const { ctx } = await setup();
    const csv = "settlement_id,amount,settled_at\nsetl_X1,100.00,2026-11-12\n";
    const dry = await postRazorpayImport(
      ctx,
      csv,
      parseImportQuery(new URLSearchParams("dryRun=1")),
    );
    expect(dry.body).toMatchObject({ rows: 1, toCreate: 1, duplicates: 0, created: 0 });
    const real = await postRazorpayImport(ctx, csv, parseImportQuery(new URLSearchParams()));
    expect(real.body).toMatchObject({ created: 1, next: null });
    const again = await postRazorpayImport(
      ctx,
      csv,
      parseImportQuery(new URLSearchParams("dryRun=1")),
    );
    expect(again.body).toMatchObject({ toCreate: 0, duplicates: 1 });
  });
  it("commits a large file in slices that each stay under the free-plan query budget", async () => {
    const { ctx, d1 } = await setup();
    const rows = Array.from(
      { length: 25 },
      (_, i) => `setl_S${String(i).padStart(3, "0")},10.00,2026-11-12`,
    );
    const csv = `settlement_id,amount,settled_at\n${rows.join("\n")}\n`;
    let offset: number | null = 0;
    let created = 0;
    let requests = 0;
    let worst = 0;
    while (offset !== null) {
      d1.resetQueryCount();
      const res = await postRazorpayImport(
        ctx,
        csv,
        parseImportQuery(new URLSearchParams(`offset=${offset}`)),
      );
      const body = res.body as { created: number; next: number | null; rows: number };
      expect(body.rows).toBe(25);
      worst = Math.max(worst, d1.queryCount);
      created += body.created;
      offset = body.next;
      requests++;
    }
    expect(requests).toBe(Math.ceil(25 / IMPORT_SLICE));
    expect(created).toBe(25);
    expect(worst, "queries per slice").toBeLessThanOrEqual(50);
  });
  it("only accepts dryRun=1 and sane offset/limit", () => {
    for (const bad of [
      "dryRun=true",
      "dryRun=0",
      "dryRun=",
      "offset=-1",
      "offset=x",
      "limit=0",
      `limit=${IMPORT_SLICE + 1}`,
    ]) {
      expect(() => parseImportQuery(new URLSearchParams(bad)), bad).toThrow();
    }
    expect(parseImportQuery(new URLSearchParams("dryRun=1&limit=5"))).toEqual({
      dryRun: true,
      offset: 0,
      limit: 5,
    });
  });
});

describe("CLI ideas and insights", () => {
  it("AI idea has no proposer; human idea is proposed by the viewer; expected value uses parseRupees", async () => {
    const { db, ctx, ownerId } = await setup();
    const base = {
      title: "Raise price",
      description: "d",
      category: "revenue",
      impact: 8,
      confidence: 6,
      ease: 5,
    };
    const ai = await postIdea(ctx, { ...base, source: "ai", expectedMonthlyRupees: "12500.50" });
    const human = await postIdea(ctx, { ...base, title: "Other" });
    expect(ai.status).toBe(201);
    const ideas = await listIdeas(db, {});
    const aiRow = ideas.find((i) => i.title === "Raise price")!;
    const humanRow = ideas.find((i) => i.title === "Other")!;
    expect(aiRow).toMatchObject({
      source: "ai",
      proposerId: null,
      expectedValuePaise: 1_250_050,
      score: 240,
    });
    expect(humanRow).toMatchObject({ source: "human", proposerId: ownerId });
    expect((human.body as { id: string }).id).toBeTruthy();
  });
  it("validates idea input and requires partner", async () => {
    const { ctx, ctxFor } = await setup();
    const ok = {
      title: "t",
      description: "",
      category: "revenue",
      impact: 5,
      confidence: 5,
      ease: 5,
    };
    await expect(postIdea(ctx, { ...ok, impact: 11 })).rejects.toMatchObject({ name: "ZodError" });
    await expect(postIdea(ctx, { ...ok, category: "x" })).rejects.toMatchObject({
      name: "ZodError",
    });
    await expect(postIdea(ctxFor("member"), ok)).rejects.toBeInstanceOf(AuthError);
  });
  it("insight is stored as ai with dedupeKey claude:<date>:<slug> and dedupes", async () => {
    const { db, ctx, ctxFor } = await setup();
    const a = await postInsight(ctx, {
      title: "Cloud costs up 40%!",
      body: "Check Cloudflare",
      severity: "warn",
    });
    expect(a).toMatchObject({ status: 201, body: { created: 1 } });
    const again = await postInsight(ctx, {
      title: "Cloud costs up 40%!",
      body: "Check Cloudflare",
      severity: "warn",
    });
    expect(again).toMatchObject({ status: 200, body: { created: 0 } });
    const [row] = await listInsights(db, { status: "open" });
    expect(row).toMatchObject({ source: "ai", severity: "warn" });
    expect(row!.dedupeKey).toMatch(/^claude:\d{4}-\d{2}-\d{2}:cloud-costs-up-40$/);
    await expect(
      postInsight(ctx, { title: "t", body: "b", severity: "high" }),
    ).rejects.toMatchObject({ name: "ZodError" });
    await expect(
      postInsight(ctxFor("member"), { title: "t", body: "b", severity: "info" }),
    ).rejects.toBeInstanceOf(AuthError);
  });
  it("slug is stable and url-safe", () => {
    expect(slug("  Hello, World! ")).toBe("hello-world");
    expect(slug("!!!")).toBe("insight");
  });
});

describe("error mapping", () => {
  it("maps zod, auth and service errors to statuses", async () => {
    const { ctx } = await setup();
    const zod = await postWorkLog(ctx, { minutes: "x" }).catch((e) => toErrorResult(e));
    expect(zod).toMatchObject({ status: 400, fieldErrors: expect.any(Object) });
    expect(toErrorResult(new AuthError(403, "no"))).toMatchObject({ status: 403 });
    expect(toErrorResult(new Error("boom"))).toEqual({
      status: 500,
      error: "Something went wrong. Please try again.",
    });
  });
});
