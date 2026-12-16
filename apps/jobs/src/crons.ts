import type { Db } from "@aurelia/db";
import { runAiDigest, type AiLike, type GeminiOptions } from "./ai-digest.ts";
import type { BlobStore } from "@aurelia/db/blob";
import { runBackup, type BackupDb } from "./backup.ts";
import { runDaily } from "./daily.ts";
import { describeError } from "./http.ts";

/**
 * Cron expressions (UTC; IST = UTC+5:30). cloudflare.config.ts must list exactly these; a test
 * compares the two. The free plan allows 5 crons per account and we use 3.
 */
export const CRON_DAILY = "30 20 * * *"; // 02:00 IST every day
export const CRON_WEEKLY_AI_DIGEST = "30 21 * * SUN"; // Monday 03:00 IST
/**
 * Weekly backup window: every minute from 21:00 to 23:59 UTC on Sunday, which is Monday 02:30 to
 * 05:29 IST. The backup is resumable and does a tiny slice of work per tick (free plan: 10 ms CPU
 * per invocation, so at most 500 rows per tick), and a finished backup costs one D1 read per
 * tick. 3 hours x 60 = 180 ticks x 500 rows = 90,000 rows per week; see `BACKUP_WINDOW_TICKS`.
 */
export const CRON_WEEKLY_BACKUP = "* 21-23 * * SUN";

export interface CronDeps {
  db: Db;
  d1: BackupDb;
  /** Null when B2 is not configured yet: the weekly backup then skips. */
  bucket: BlobStore | null;
  ai: AiLike;
  gemini?: GeminiOptions;
  aiModel: string;
  aiFallbackModel: string | undefined;
  aiGatewayId: string | undefined;
}

/** Collapse whitespace so " 30  20 * * *" still matches. */
const normalise = (cron: string): string => cron.trim().replace(/\s+/g, " ");

/**
 * Dispatch a scheduled event. Daily and backup failures are logged and re-thrown so the failed
 * invocation shows up in the Cloudflare dashboard; the AI digest never throws (it logs and
 * returns zero counts).
 */
export async function runScheduled(
  cron: string,
  deps: CronDeps,
  now: Date = new Date(),
): Promise<void> {
  switch (normalise(cron)) {
    case CRON_DAILY: {
      try {
        const r = await runDaily(deps.db);
        console.log(`daily: ${r.insights} new insight(s), ${r.snapshots} KPI snapshot(s)`);
      } catch (err) {
        console.error(`daily job failed: ${describeError(err)}`);
        throw err;
      }
      return;
    }
    case CRON_WEEKLY_AI_DIGEST: {
      const r = await runAiDigest(deps.db, deps.ai, {
        actorId: null,
        ...(deps.gemini ? { gemini: deps.gemini } : {}),
        model: deps.aiModel,
        ...(deps.aiFallbackModel ? { fallbackModel: deps.aiFallbackModel } : {}),
        ...(deps.aiGatewayId ? { gatewayId: deps.aiGatewayId } : {}),
      });
      console.log(`ai digest: ${r.insights} insight(s), ${r.ideas} idea(s) (${r.model})`);
      return;
    }
    case CRON_WEEKLY_BACKUP: {
      if (!deps.bucket) {
        // B2 is not configured (placeholder bindings, no dev R2). Return normally so the cron
        // never error-loops; D1 Time Travel is the recovery path until then
        // (docs/playbooks/restore.md).
        console.warn("backup skipped: Backblaze B2 is not configured (B2_* bindings unset)");
        return;
      }
      try {
        const r = await runBackup(deps.d1, deps.bucket, now);
        if (!r.alreadyDone) {
          console.log(
            `backup ${r.date}: ${r.status}, ${r.tablesDone}/${r.tablesTotal} tables, ${r.rows} rows, pruned ${r.pruned}`,
          );
        }
      } catch (err) {
        console.error(`backup failed: ${describeError(err)}`);
        throw err;
      }
      return;
    }
    default:
      console.warn(`scheduled: unknown cron "${cron}"`);
  }
}
