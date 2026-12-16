import { runRules, todayIST } from "@aurelia/core";
import {
  getSettingValue,
  loadRuleContext,
  saveKpiSnapshots,
  upsertInsights,
  type Db,
} from "@aurelia/db";
import { BACKUP_STATE_KEY, backupHealthDraft } from "./backup.ts";

export interface DailyResult {
  /** New insight rows written (duplicates by dedupeKey are skipped). */
  insights: number;
  /** KPI snapshot rows upserted for `asOf`. */
  snapshots: number;
}

/**
 * Daily job: evaluate the rule-based insights (plus the backup health check) and snapshot
 * today's KPIs.
 * Safe to run any number of times per day: insights dedupe on `dedupeKey`, and snapshots upsert
 * on (date, metric).
 */
export async function runDaily(
  db: Db,
  asOf: string = todayIST(),
  now: Date = new Date(),
): Promise<DailyResult> {
  // `aggregate`: the ledger is collapsed to (date, account, member, product) sums in SQL so JS
  // work stays small on the Workers free plan (10 ms CPU per invocation). Results are identical.
  const ctx = await loadRuleContext(db, asOf, { aggregate: true });
  const drafts = runRules(ctx);
  // Also flag a weekly backup that did not finish (one settings read; deduped per window).
  const backupWarning = backupHealthDraft(await getSettingValue(db, BACKUP_STATE_KEY), now);
  if (backupWarning) drafts.push(backupWarning);
  const insights = await upsertInsights(db, drafts, "rule", { actorId: null });
  const snapshots = await saveKpiSnapshots(db, asOf, ctx.kpis);
  return { insights, snapshots };
}
