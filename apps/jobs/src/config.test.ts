import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { demoSeedSql, createDb, type Db } from "@aurelia/db";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import config from "../cloudflare.config.ts";
import type { AiLike } from "./ai-digest.ts";
import { backupsBucket } from "./backup.ts";
import { CRON_DAILY, CRON_WEEKLY_AI_DIGEST, CRON_WEEKLY_BACKUP, runScheduled } from "./crons.ts";
import { FakeR2 } from "./test-helpers.ts";

const evaluate = (mode: string) => {
  const resolved = (config as unknown as (ctx: { mode: string }) => { worker: any })({ mode });
  return resolved.worker;
};

describe("cloudflare.config.ts", () => {
  it("lists exactly the three crons the worker dispatches on", () => {
    const schedules = evaluate("production").triggers.map((t: { schedule: string }) => t.schedule);
    expect(schedules).toEqual([CRON_DAILY, CRON_WEEKLY_AI_DIGEST, CRON_WEEKLY_BACKUP]);
    expect(schedules.length).toBeLessThanOrEqual(5); // free plan cap
  });

  it("uses the shared local D1 id in development and a placeholder in production", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../../../packages/db/src/seed/apply-local.ts"),
      "utf8",
    );
    const localId = /LOCAL_DB_ID = "([^"]+)"/.exec(source)![1];
    expect(evaluate("development").env.DB).toMatchObject({ type: "d1", id: localId });
    expect(evaluate("production").env.DB).toMatchObject({
      type: "d1",
      id: "5e0dddf7-1620-4282-a80d-14bbf63925d4",
    });
  });

  it("binds what the code reads", () => {
    const w = evaluate("production");
    expect(w).toMatchObject({ name: "aurelia-jobs", compatibilityFlags: ["nodejs_compat"] });
    expect(w.exports).toHaveProperty("JobsRpc");
    expect(w.exports).toHaveProperty("default");
    expect(w.env.AI).toMatchObject({ type: "ai" });
    expect(w.env.RAZORPAY_WEBHOOK_SECRET).toMatchObject({ type: "secret" });
    expect(w.env.GEMINI_API_KEY).toMatchObject({ type: "secret" });
    expect(w.env.AI_MODEL.value).toBe("@cf/openai/gpt-oss-120b");
    expect(w.env.AI_FALLBACK_MODEL.value).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(w.env.AI_GATEWAY_ID.value).toBe("aurelia");
    expect(w.env.GEMINI_MODEL.value).toMatch(/^gemini-/);
    expect(w.env.ENVIRONMENT.value).toBe("production");
    expect(evaluate("development").env.ENVIRONMENT.value).toBe("development");
  });
});

describe("R2_ENABLED flag", () => {
  const flag = (): boolean => {
    const source = readFileSync(join(import.meta.dirname, "../cloudflare.config.ts"), "utf8");
    return /const R2_ENABLED = (true|false);/.exec(source)![1] === "true";
  };

  it("binds BACKUPS in production only when the flag is true", () => {
    const backups = evaluate("production").env.BACKUPS;
    if (flag()) expect(backups).toMatchObject({ type: "r2", name: "aurelia-backups" });
    else expect(backups).toBeUndefined();
  });

  it("always binds BACKUPS in development (local simulator needs no account)", () => {
    expect(evaluate("development").env.BACKUPS).toMatchObject({
      type: "r2",
      name: "aurelia-backups",
    });
  });
});

describe("backupsBucket", () => {
  it("returns the binding when present and null when absent", () => {
    const r2 = new FakeR2();
    expect(backupsBucket({ BACKUPS: r2 })).toBe(r2);
    expect(backupsBucket({})).toBeNull();
  });
});

describe("runScheduled", () => {
  let db: Db;
  let d1: TestD1;
  let r2: FakeR2;
  let ai: AiLike;
  beforeEach(async () => {
    ({ db, d1 } = await createTestDb());
    await d1.exec(demoSeedSql("2026-12-15"));
    r2 = new FakeR2();
    ai = { run: vi.fn(async () => ({ response: { insights: [], ideas: [] } })) };
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  const deps = () => ({
    db,
    d1,
    bucket: r2,
    ai,
    aiModel: "@cf/openai/gpt-oss-120b",
    aiFallbackModel: undefined,
    aiGatewayId: "aurelia",
  });
  const count = (t: string): number =>
    Number((d1.sqlite.prepare(`select count(*) as c from ${t}`).get() as { c: number }).c);

  it("dispatches the daily cron to runDaily", async () => {
    await runScheduled(CRON_DAILY, deps());
    expect(count("kpi_snapshots")).toBeGreaterThan(0);
  });

  it("tolerates odd whitespace in the cron string", async () => {
    await runScheduled(" 30  20 * * * ", deps());
    expect(count("kpi_snapshots")).toBeGreaterThan(0);
  });

  it("dispatches the digest cron to the AI (and never throws on junk)", async () => {
    await expect(runScheduled(CRON_WEEKLY_AI_DIGEST, deps())).resolves.toBeUndefined();
    expect(ai.run).toHaveBeenCalledTimes(1);
  });

  it("dispatches the backup cron and ticks to completion", async () => {
    await runScheduled(CRON_WEEKLY_BACKUP, deps(), new Date("2026-12-14T22:00:00Z"));
    expect(r2.objects.size).toBeGreaterThan(0);
  });

  it("skips the backup cron with one warning and no throw when R2 is absent", async () => {
    await expect(
      runScheduled(
        CRON_WEEKLY_BACKUP,
        { ...deps(), bucket: null },
        new Date("2026-12-14T22:00:00Z"),
      ),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
    expect(r2.calls).toEqual({ put: 0, list: 0, delete: 0 });
  });

  it("ignores unknown crons", async () => {
    await runScheduled("* * * * *", deps());
    expect(r2.objects.size).toBe(0);
    expect(console.warn).toHaveBeenCalled();
  });

  it("rethrows daily failures so the invocation is marked failed", async () => {
    const broken = {
      ...deps(),
      db: createDb({
        prepare: () => {
          throw new Error("db down");
        },
      } as never),
    };
    await expect(runScheduled(CRON_DAILY, broken)).rejects.toThrow();
  });
});
