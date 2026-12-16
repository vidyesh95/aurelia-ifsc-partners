/** API response shapes (all money is integer paise). */
export interface Me {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface PnlMonth {
  month: string;
  income: number;
  expenses: number;
  net: number;
}

export interface PnlReport {
  fy: string;
  months: PnlMonth[];
  totals: { income: number; expenses: number; net: number; marginBp: number | null };
  byAccount: Array<{ code: string; name: string; type: string; amount: number }>;
}

export interface KpiReport {
  asOf: string;
  kpis: Record<string, unknown>;
}

export interface Task {
  id: string;
  title: string;
  status: string;
  /** 1 (highest) to 4 (lowest). */
  priority: number;
  /** One of revenue, cost, growth, ops, compliance. */
  impact: string;
  dueOn: string | null;
  assigneeId: string | null;
}

export interface EntryResult {
  entryId: string;
  created: boolean;
}

export interface ImportResult {
  rows: number;
  toCreate: number;
  duplicates: number;
  created: number;
  /** Rows the parser rejected (line numbers and reasons). */
  problems?: Array<{ line: number; message: string }>;
  /** Commit responses only: offset of the next slice to send, or null when finished. */
  next?: number | null;
}

export interface InsightResult {
  /** Number of new insights stored; 0 means one with the same dedupe key already exists. */
  created: number;
}
