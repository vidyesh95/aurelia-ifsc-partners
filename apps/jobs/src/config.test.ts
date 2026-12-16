import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { demoSeedSql, createDb, type Db } from "@aurelia/db";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import config from "../cloudflare.config.ts";
import type { AiLike } from "./ai-digest.ts";
import { backupStore } from "./backup.ts";
import { CRON_DAILY, CRON_WEEKLY_AI_DIGEST, CRON_WEEKLY_BACKUP, runScheduled } from "./crons.ts";
import { FakeBlobStore } from "./test-helpers.ts";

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

  it("names weekdays instead of numbering them", () => {
    // Cloudflare cron numbers weekdays 1-7 with 1 = Sunday and rejects 0, unlike Unix cron
    // (0 = Sunday, 1 = Monday). Names (SUN..SAT) mean the same thing on both.
    for (const schedule of [CRON_DAILY, CRON_WEEKLY_AI_DIGEST, CRON_WEEKLY_BACKUP]) {
      const dayOfWeek = schedule.trim().split(/\s+/)[4];
      expect(dayOfWeek, schedule).toMatch(/^(\*|[A-Z]{3}([-,][A-Z]{3})*)$/);
    }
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

describe("storage bindings", () => {
  it("never binds R2 in production; B2 text and secret bindings are present", () => {
    const env = evaluate("production").env;
    expect(env.BACKUPS).toBeUndefined();
    expect(Object.values(env).some((b) => (b as { type?: string })?.type === "r2")).toBe(false);
    for (const name of ["B2_S3_ENDPOINT", "B2_REGION", "B2_BUCKET"]) {
      expect(env[name]).toMatchObject({ type: "text" });
      expect(env[name].value).not.toMatch(/^TODO/i); // provisioned values, not placeholders
    }
    expect(env.B2_S3_ENDPOINT.value).toMatch(/^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com$/);
    expect(env.B2_S3_ENDPOINT.value).toContain(env.B2_REGION.value);
    expect(env.B2_PREFIX).toMatchObject({ type: "text", value: "" });
    expect(env.B2_KEY_ID).toMatchObject({ type: "secret" });
    expect(env.B2_APPLICATION_KEY).toMatchObject({ type: "secret" });
  });

  it("keeps the production config 'not configured' while the key secrets are 'none'", () => {
    const env = evaluate("production").env;
    const text = (k: string): string => env[k].value;
    expect(
      backupStore({
        B2_S3_ENDPOINT: text("B2_S3_ENDPOINT"),
        B2_REGION: text("B2_REGION"),
        B2_BUCKET: text("B2_BUCKET"),
        B2_PREFIX: text("B2_PREFIX"),
        B2_KEY_ID: "none",
        B2_APPLICATION_KEY: "none",
      }),
    ).toBeNull();
  });

  it("binds only the simulated R2 bucket in development, and no B2 settings", () => {
    const env = evaluate("development").env;
    expect(env.BACKUPS).toMatchObject({ type: "r2", name: "aurelia-backups" });
    for (const name of [
      "B2_S3_ENDPOINT",
      "B2_REGION",
      "B2_BUCKET",
      "B2_KEY_ID",
      "B2_APPLICATION_KEY",
    ]) {
      expect(env[name]).toBeUndefined();
    }
  });
});

describe("backupStore", () => {
  const b2 = {
    B2_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
    B2_REGION: "us-west-004",
    B2_BUCKET: "aurelia-private",
    B2_KEY_ID: "id",
    B2_APPLICATION_KEY: "key",
  };

  it("is null with neither B2 nor an R2 binding", () => {
    expect(backupStore({})).toBeNull();
  });

  it("uses the dev R2 binding when B2 is not configured", async () => {
    const r2 = new FakeBlobStore();
    // The R2 binding shape differs from our store; adapt the fake the way a bucket looks.
    const binding = {
      put: (k: string, v: Uint8Array | string) => r2.put(k, v),
      get: async () => null,
      list: async () => ({ objects: [{ key: "x" }], truncated: false }),
      delete: async (k: string | string[]) => r2.delete(k),
    };
    const store = backupStore({ BACKUPS: binding })!;
    await store.put("a", "b");
    expect(r2.text("a")).toBe("b");
    expect(await store.list()).toEqual({ keys: ["x"] });
  });

  it("prefers B2 when fully configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
    const binding = { put: vi.fn(), get: vi.fn(), list: vi.fn(), delete: vi.fn() };
    const store = backupStore({ ...b2, BACKUPS: binding })!;
    await store.put("backups/x", "y");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(binding.put).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("runScheduled", () => {
  let db: Db;
  let d1: TestD1;
  let r2: FakeBlobStore;
  let ai: AiLike;
  beforeEach(async () => {
    ({ db, d1 } = await createTestDb());
    await d1.exec(demoSeedSql("2026-12-15"));
    r2 = new FakeBlobStore();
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

  it("skips the backup cron with one warning and no throw when no store is configured", async () => {
    await expect(
      runScheduled(
        CRON_WEEKLY_BACKUP,
        { ...deps(), bucket: null },
        new Date("2026-12-14T22:00:00Z"),
      ),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
    expect(r2.calls).toEqual({ put: 0, get: 0, list: 0, delete: 0 });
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
