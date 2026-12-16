import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Db } from "../client.ts";
import { createTestDb, type TestD1 } from "../testing/index.ts";
import {
  createContent,
  createContentBulk,
  deleteContent,
  getContent,
  listContent,
  listContentWithMetrics,
  updateContent,
  upsertContentMetrics,
} from "./content.ts";

let db: Db;
let d1: TestD1;
const actor = { actorId: null };

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
});

describe("content", () => {
  it("creates, updates, lists and deletes (metrics cascade)", async () => {
    const { id } = await createContent(
      db,
      { kind: "free", platform: "youtube", title: "Video 1", youtubeId: "abc" },
      actor,
    );
    expect(await getContent(db, id)).toMatchObject({ status: "idea", publishedAt: null });
    const updated = await updateContent(
      db,
      id,
      { status: "published", publishedAt: "2026-12-01" },
      actor,
    );
    expect(updated).toMatchObject({ status: "published", publishedAt: "2026-12-01" });
    await upsertContentMetrics(db, [{ contentId: id, date: "2026-12-02", views: 10 }], actor);
    expect(await listContent(db, { kind: "free" })).toHaveLength(1);
    expect(await listContent(db, { kind: "premium" })).toHaveLength(0);
    await deleteContent(db, id, actor);
    expect(await getContent(db, id)).toBeNull();
    expect(await d1.prepare("select count(*) as c from content_metrics_daily").first("c")).toBe(0);
  });

  it("rejects duplicate youtube ids and bad input", async () => {
    await createContent(
      db,
      { kind: "free", platform: "youtube", title: "A", youtubeId: "dup" },
      actor,
    );
    await expect(
      createContent(db, { kind: "free", platform: "youtube", title: "B", youtubeId: "dup" }, actor),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      createContent(db, { kind: "weird" as never, platform: "youtube", title: "C" }, actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(updateContent(db, "nope", { title: "x" }, actor)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("content metrics", () => {
  it("bulk upserts, dedupes on (contentId, date) and overwrites existing days", async () => {
    const { id: a } = await createContent(
      db,
      { kind: "free", platform: "youtube", title: "A", publishedAt: "2026-11-01" },
      actor,
    );
    const { id: b } = await createContent(
      db,
      { kind: "premium", platform: "premium_site", title: "B", publishedAt: "2026-11-20" },
      actor,
    );
    const rows = Array.from({ length: 60 }, (_, i) => ({
      contentId: a,
      date: `2026-11-${String((i % 30) + 1).padStart(2, "0")}`,
      views: i < 30 ? 100 : 200, // second pass over the same dates wins
      siteClicks: 2,
    }));
    expect(
      await upsertContentMetrics(
        db,
        [...rows, { contentId: b, date: "2026-11-25", views: 7, watchMinutes: 30, subsGained: 1 }],
        actor,
      ),
    ).toBe(31);
    expect(await d1.prepare("select count(*) as c from content_metrics_daily").first("c")).toBe(31);
    expect(
      await d1
        .prepare(
          "select views from content_metrics_daily where content_id = ? and date = '2026-11-01'",
        )
        .bind(a)
        .first("views"),
    ).toBe(200);

    expect(
      await upsertContentMetrics(db, [{ contentId: a, date: "2026-11-01", views: 5 }], actor),
    ).toBe(1);
    expect(
      await d1
        .prepare(
          "select views, site_clicks as c from content_metrics_daily where content_id = ? and date = '2026-11-01'",
        )
        .bind(a)
        .first(),
    ).toEqual({ views: 5, c: 2 }); // omitted siteClicks leaves the stored clicks alone
    expect(await upsertContentMetrics(db, [], actor)).toBe(0);
    await expect(
      upsertContentMetrics(db, [{ contentId: a, date: "2026-11-01", views: -1 }], actor),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      upsertContentMetrics(db, [{ contentId: "ghost", date: "2026-11-01" }], actor),
    ).rejects.toThrow();
  });

  it("only touches site_clicks when the row provides it; new days start at 0", async () => {
    const { id } = await createContent(
      db,
      { kind: "free", platform: "youtube", title: "A" },
      actor,
    );
    const clicks = async (date: string) =>
      d1
        .prepare(
          "select site_clicks as c from content_metrics_daily where content_id = ? and date = ?",
        )
        .bind(id, date)
        .first("c");
    await upsertContentMetrics(
      db,
      [
        { contentId: id, date: "2026-12-01", views: 1, siteClicks: 9 },
        { contentId: id, date: "2026-12-02", views: 1, siteClicks: 4 },
      ],
      actor,
    );
    d1.resetQueryCount();
    await upsertContentMetrics(
      db,
      [
        { contentId: id, date: "2026-12-01", views: 50 }, // Studio import: no clicks
        { contentId: id, date: "2026-12-02", views: 60, siteClicks: 0 }, // explicit reset
        { contentId: id, date: "2026-12-03", views: 70 }, // new day
      ],
      actor,
    );
    expect(d1.queryCount).toBe(3); // one insert per group + one audit row, no reads
    expect(await clicks("2026-12-01")).toBe(9);
    expect(await clicks("2026-12-02")).toBe(0);
    expect(await clicks("2026-12-03")).toBe(0);
    expect(
      await d1
        .prepare(
          "select views from content_metrics_daily where content_id = ? and date = '2026-12-01'",
        )
        .bind(id)
        .first("views"),
    ).toBe(50);
  });

  it("aggregates per content over a date range, including items with no data", async () => {
    const { id: a } = await createContent(
      db,
      { kind: "free", platform: "youtube", title: "A", publishedAt: "2026-11-01" },
      actor,
    );
    const { id: b } = await createContent(
      db,
      { kind: "free", platform: "youtube", title: "B" },
      actor,
    );
    await upsertContentMetrics(
      db,
      [
        {
          contentId: a,
          date: "2026-12-01",
          views: 10,
          watchMinutes: 20,
          subsGained: 1,
          siteClicks: 2,
        },
        {
          contentId: a,
          date: "2026-12-02",
          views: 30,
          watchMinutes: 40,
          subsGained: 0,
          siteClicks: 3,
        },
        { contentId: a, date: "2026-12-09", views: 1000 },
      ],
      actor,
    );
    const rows = await listContentWithMetrics(db, { start: "2026-12-01", end: "2026-12-05" });
    expect(rows.map((r) => r.id)).toEqual([a, b]);
    expect(rows[0]).toMatchObject({ views: 40, watchMinutes: 60, subsGained: 1, siteClicks: 5 });
    expect(rows[1]).toMatchObject({ views: 0, watchMinutes: 0, subsGained: 0, siteClicks: 0 });
    expect((await listContentWithMetrics(db, {}))[0]!.views).toBe(1040);
  });
});

describe("createContentBulk", () => {
  it("creates many items in one atomic batch with audit rows and a bounded query count", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      kind: "free" as const,
      platform: "youtube" as const,
      title: `Video ${i}`,
      youtubeId: `yt${i}`,
      publishedAt: "2026-12-01",
    }));
    d1.resetQueryCount();
    const { ids } = await createContentBulk(db, rows, actor);
    // 25 rows x 12 columns => 100/12 = 8 rows per INSERT => 4 inserts; 25 audit rows / 14 => 2.
    expect(d1.queryCount).toBeLessThanOrEqual(6);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    expect(await getContent(db, ids[7]!)).toMatchObject({ title: "Video 7", status: "published" });
    expect(
      await d1
        .prepare("select count(*) as c from audit_log where action = 'content.create'")
        .first("c"),
    ).toBe(25);
  });

  it("is all-or-nothing: a bad or duplicate row writes nothing", async () => {
    await createContent(
      db,
      { kind: "free", platform: "youtube", title: "Seed", youtubeId: "dup" },
      actor,
    );
    await expect(
      createContentBulk(
        db,
        [
          { kind: "free", platform: "youtube", title: "ok" },
          { kind: "free", platform: "youtube", title: "dupe", youtubeId: "dup" },
        ],
        actor,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      createContentBulk(
        db,
        [
          { kind: "free", platform: "youtube", title: "ok" },
          { kind: "free", platform: "youtube", title: "  " },
        ],
        actor,
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(await d1.prepare("select count(*) as c from content").first("c")).toBe(1);
    expect(await createContentBulk(db, [], actor)).toEqual({ ids: [] });
  });
});
