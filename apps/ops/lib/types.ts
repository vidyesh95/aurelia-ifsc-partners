/**
 * Stable view-model types returned by `lib/data.ts`.
 *
 * Everything here must be JSON-serializable: these values cross the server to client component
 * boundary. Money is integer paise; dates are ISO `YYYY-MM-DD`; months are `YYYY-MM`.
 */
import type { FyLabel, IsoDate, MonthKey, Paise } from "./format";

export type { FyLabel, IsoDate, MonthKey, Paise };

export type DataSource = "fixture" | "d1";

export type KpiUnit = "paise" | "percent" | "months" | "count";

export type KpiId =
  | "revenue_mtd"
  | "expenses_mtd"
  | "net_mtd"
  | "revenue_fytd"
  | "net_fytd"
  | "margin"
  | "cash"
  | "runway"
  | "mrr"
  | "active_subs"
  | "yt_to_paid";

export interface KpiDefinitionView {
  id: KpiId;
  label: string;
  unit: KpiUnit;
  /** Plain-language definition shown in the tile tooltip. */
  description: string;
  /** Shown as a tooltip on "—" when the value is null (it cannot be computed yet). */
  nullHint?: string;
}

export interface KpiValue {
  id: KpiId;
  /** In `unit` terms: paise, percent (12.5 = 12.5%), months, or a count. Null = not computable. */
  value: number | null;
  /** Same unit, for the comparison period. Null = nothing to compare against. */
  previous: number | null;
  /** Human label of the comparison period, e.g. "1-16 Nov". */
  comparedTo: string;
  goodDirection: "up" | "down";
}

export interface TrendPoint {
  month: MonthKey;
  /** Null for months after `asOf` (nothing has happened yet). */
  revenue: Paise | null;
  expenses: Paise | null;
  net: Paise | null;
}

export interface CategoryTotal {
  group: string;
  amount: Paise;
}

/** UI severity. The database stores "warn"; it is mapped to "warning" here. */
export type Severity = "critical" | "warning" | "info" | "good";

export interface InsightView {
  id: string;
  severity: Severity;
  title: string;
  body: string;
  metrics: Record<string, number | null> | null;
  status: "new" | "acked" | "actioned" | "dismissed";
  source: "rule" | "ai";
  createdAt: string;
}

export type TaskStatus = "todo" | "doing" | "blocked" | "done";
export type TaskImpact = "revenue" | "cost" | "growth" | "ops" | "compliance";

export interface TaskView {
  id: string;
  title: string;
  description: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  projectName: string | null;
  status: TaskStatus;
  /** 1 (urgent) .. 4 (low). */
  priority: number;
  impact: TaskImpact;
  dueOn: IsoDate | null;
  estimateMinutes: number | null;
  recurrence: string | null;
  createdBy: string | null;
  overdue: boolean;
}

export interface OnboardingStep {
  id: string;
  label: string;
  detail: string;
  done: boolean;
  href: string;
}

export interface Dashboard {
  fy: FyLabel;
  asOf: IsoDate;
  source: DataSource;
  /** False for members/viewers: financial figures are partner-only. */
  financeVisible: boolean;
  kpis: KpiValue[];
  trend: TrendPoint[];
  expensesByGroup: CategoryTotal[];
  topInsights: InsightView[];
  weekFocus: TaskView[];
  /** Present (non-null) only while the ledger is empty. */
  onboarding: OnboardingStep[] | null;
}
