import type { InsightDraft } from "@aurelia/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import {
  createIdea,
  getInsight,
  isTeamVisibleInsight,
  kpiHistory,
  kpiScalars,
  latestKpiSnapshots,
  listIdeas,
  listInsights,
  saveKpiSnapshots,
  setInsightStatus,
  updateIdea,
  upsertInsights,
} from "./insights.ts";
import { createMember } from "./members.ts";

let db: Db;
let d1: TestD1;
let me: string;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  ({ id: me } = await createMember(
    db,
    { name: "Me", email: "me@example.com", role: "owner", type: "partner", profitShareBp: 10000 },
    { actorId: null },
  ));
});

const draft = (key: string, severity: InsightDraft["severity"] = "info"): InsightDraft => ({
  ruleId: "rule_x",
  severity,
  title: `Title ${key}`,
  body: "Body",
  metrics: { a: 1, b: null },
  dedupeKey: key,
});

describe("upsertInsights", () => {
  it("dedupes on dedupeKey and returns the inserted count", async () => {
    expect(await upsertInsights(db, [draft("k1"), draft("k2"), draft("k1")], "rule")).toBe(2);
    expect(await upsertInsights(db, [draft("k1"), draft("k2")], "rule")).toBe(0);
    expect(await upsertInsights(db, [draft("k1"), draft("k3")], "rule")).toBe(1);
    expect(await upsertInsights(db, [], "rule")).toBe(0);
    const all = await listInsights(db, {});
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({
      source: "rule",
      ruleId: "rule_x",
      status: "new",
      metrics: { a: 1, b: null },
    });
  });

  it("does not resurrect or alter a dismissed insight when the same key comes back", async () => {
    await upsertInsights(db, [draft("k1")], "rule");
    const [row] = await listInsights(db, {});
    await setInsightStatus(db, row!.id, "dismissed", { actorId: me });
    expect(await upsertInsights(db, [{ ...draft("k1"), title: "Changed" }], "rule")).toBe(0);
    const [after] = await listInsights(db, {});
    expect(after).toMatchObject({ status: "dismissed", actedBy: me, title: "Title k1" });
  });

  it("handles more drafts than fit in one statement and AI drafts without a rule id", async () => {
    const many = Array.from({ length: 40 }, (_, i) => draft(`bulk:${i}`));
    expect(await upsertInsights(db, many, "rule")).toBe(40);
    expect(await upsertInsights(db, [{ ...draft("ai:1"), ruleId: undefined }], "ai")).toBe(1);
    const ai = (await listInsights(db, { limit: 200 })).find((i) => i.dedupeKey === "ai:1");
    expect(ai).toMatchObject({ source: "ai", ruleId: null });
  });

  it("orders by severity then newest, and 'open' excludes actioned and dismissed", async () => {
    await upsertInsights(db, [draft("i1", "info"), draft("w1", "warn")], "rule");
    await new Promise((r) => setTimeout(r, 5));
    await upsertInsights(db, [draft("c1", "critical"), draft("w2", "warn")], "rule");
    expect((await listInsights(db, {})).map((i) => i.dedupeKey)).toEqual(["c1", "w2", "w1", "i1"]);
    const all = await listInsights(db, {});
    await setInsightStatus(db, all.find((i) => i.dedupeKey === "c1")!.id, "actioned", {
      actorId: me,
    });
    await setInsightStatus(db, all.find((i) => i.dedupeKey === "w2")!.id, "acked", { actorId: me });
    expect((await listInsights(db, { status: "open" })).map((i) => i.dedupeKey)).toEqual([
      "w2",
      "w1",
      "i1",
    ]);
    expect((await listInsights(db, { status: "actioned" })).map((i) => i.dedupeKey)).toEqual([
      "c1",
    ]);
    expect(await listInsights(db, { status: "open", limit: 2 })).toHaveLength(2);
    await expect(setInsightStatus(db, "nope", "acked", { actorId: me })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("listInsights audience", () => {
  const withRule = (key: string, ruleId: string): InsightDraft => ({ ...draft(key), ruleId });

  it("team audience returns only team-visible rules, never AI, and drops metrics", async () => {
    await upsertInsights(
      db,
      [
        withRule("c1", "compliance_due_soon"),
        withRule("l1", "low_click_video"),
        withRule("r1", "runway_low"),
        withRule("p1", "product_loss"),
      ],
      "rule",
    );
    // An AI insight that even claims a team-visible rule id stays partner-only.
    await upsertInsights(db, [withRule("a1", "compliance_due_soon")], "ai");

    const team = await listInsights(db, { audience: "team" });
    expect(team.map((i) => i.dedupeKey).sort()).toEqual(["c1", "l1"]);
    expect(team.every((i) => i.metrics === null && i.source === "rule")).toBe(true);

    const all = await listInsights(db, { audience: "all" });
    expect(all).toHaveLength(5);
    expect(all.find((i) => i.dedupeKey === "r1")!.metrics).toEqual({ a: 1, b: null });
    expect((await listInsights(db)).length).toBe(5);
  });

  it("applies the audience filter together with status and limit", async () => {
    await upsertInsights(
      db,
      [withRule("c1", "compliance_due_soon"), withRule("c2", "compliance_due_soon")],
      "rule",
    );
    const [first] = await listInsights(db, { audience: "team" });
    await setInsightStatus(db, first!.id, "dismissed", { actorId: me });
    expect(await listInsights(db, { audience: "team", status: "open" })).toHaveLength(1);
    expect(await listInsights(db, { audience: "team", limit: 1 })).toHaveLength(1);
  });

  it("isTeamVisibleInsight mirrors the SQL rule and getInsight finds by id", async () => {
    expect(isTeamVisibleInsight({ source: "rule", ruleId: "low_click_video" })).toBe(true);
    expect(isTeamVisibleInsight({ source: "rule", ruleId: "runway_low" })).toBe(false);
    expect(isTeamVisibleInsight({ source: "rule", ruleId: null })).toBe(false);
    expect(isTeamVisibleInsight({ source: "ai", ruleId: "low_click_video" })).toBe(false);
    await upsertInsights(db, [withRule("c1", "compliance_due_soon")], "rule");
    const [row] = await listInsights(db);
    expect(await getInsight(db, row!.id)).toMatchObject({ dedupeKey: "c1" });
    expect(await getInsight(db, "missing")).toBeNull();
  });
});

describe("ideas", () => {
  it("lists by score descending, updates re-score", async () => {
    const low = await createIdea(
      db,
      { title: "low", category: "ops", impact: 2, confidence: 2, ease: 2 },
      { actorId: me },
    );
    const high = await createIdea(
      db,
      {
        title: "high",
        category: "revenue",
        impact: 9,
        confidence: 8,
        ease: 7,
        expectedValuePaise: 100_000,
      },
      { actorId: me },
    );
    const mid = await createIdea(
      db,
      { title: "mid", category: "cost", impact: 5, confidence: 5, ease: 5, source: "ai" },
      { actorId: me },
    );
    expect((await listIdeas(db)).map((i) => [i.title, i.score])).toEqual([
      ["high", 504],
      ["mid", 125],
      ["low", 8],
    ]);
    const updated = await updateIdea(
      db,
      low.id,
      { impact: 10, confidence: 10, ease: 10, status: "backlog" },
      { actorId: me },
    );
    expect(updated).toMatchObject({ score: 1000, status: "backlog" });
    expect((await listIdeas(db))[0]!.title).toBe("low");
    expect((await listIdeas(db, { category: "revenue" })).map((i) => i.id)).toEqual([high.id]);
    expect((await listIdeas(db, { status: "suggested" })).map((i) => i.id).sort()).toEqual(
      [high.id, mid.id].sort(),
    );
    expect((await listIdeas(db)).find((i) => i.id === high.id)!.proposerId).toBe(me);
  });

  it("validates scores", async () => {
    await expect(
      createIdea(
        db,
        { title: "x", category: "ops", impact: 0, confidence: 5, ease: 5 },
        { actorId: me },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      createIdea(
        db,
        { title: "x", category: "ops", impact: 5.5, confidence: 5, ease: 5 },
        { actorId: me },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(updateIdea(db, "nope", { title: "y" }, { actorId: me })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("KPI snapshots", () => {
  it("saves scalar KPIs (skipping arrays), upserts, and returns the latest day", async () => {
    const kpis = {
      cash: 100,
      runwayMonths: null,
      mrr: 50,
      costGrowthByGroupMoM: [{ group: "x" }],
      bad: Number.NaN,
    };
    expect(kpiScalars(kpis)).toEqual({ cash: 100, runwayMonths: null, mrr: 50, bad: null });
    expect(await saveKpiSnapshots(db, "2026-12-15", kpis)).toBe(4);
    expect(await saveKpiSnapshots(db, "2026-12-16", { ...kpis, cash: 120 })).toBe(4);
    expect(await saveKpiSnapshots(db, "2026-12-16", { cash: 130 })).toBe(1);
    expect(await latestKpiSnapshots(db)).toEqual({
      date: "2026-12-16",
      values: { bad: null, cash: 130, mrr: 50, runwayMonths: null },
    });
    expect(await kpiHistory(db, "cash")).toEqual([
      { date: "2026-12-15", value: 100 },
      { date: "2026-12-16", value: 130 },
    ]);
    expect(await kpiHistory(db, "cash", { start: "2026-12-16" })).toHaveLength(1);
    expect(await d1.prepare("select count(*) as c from kpi_snapshots").first("c")).toBe(8);
  });

  it("returns null when empty", async () => {
    expect(await latestKpiSnapshots(db)).toBeNull();
    expect(await saveKpiSnapshots(db, "2026-12-16", {})).toBe(0);
  });
});
