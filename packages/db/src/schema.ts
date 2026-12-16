/**
 * Drizzle schema for Cloudflare D1 (SQLite).
 *
 * Conventions
 * - TEXT ids (ULIDs from `newId()`), except seeded accounts which use `acc_<code>`.
 * - snake_case SQL columns, camelCase TS. Money is INTEGER paise in `*_paise` columns.
 * - Dates are TEXT `YYYY-MM-DD` (IST calendar dates). Timestamps are TEXT ISO-8601 UTC.
 * - Booleans are INTEGER 0/1 (`mode: 'boolean'`).
 * - Enums are enforced by CHECK constraints (and typed with `text({ enum })`).
 * - Posted journal lines are never updated or deleted: corrections are reversal entries.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { newId } from "./ids.ts";

// ---------------------------------------------------------------------------------------------
// Enum value lists (exported for validation and UI)
// ---------------------------------------------------------------------------------------------
export const MEMBER_ROLES = ["owner", "partner", "member", "viewer"] as const;
export const MEMBER_TYPES = ["partner", "employee", "contractor"] as const;
export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
export const GST_ROLES = [
  "input_cgst",
  "input_sgst",
  "input_igst",
  "output_cgst",
  "output_sgst",
  "output_igst",
] as const;
export const COUNTERPARTY_KINDS = ["vendor", "customer", "platform"] as const;
export const PRODUCT_KINDS = ["course", "plan", "live_class", "channel", "other"] as const;
export const ENTRY_SOURCES = ["manual", "razorpay", "import", "youtube", "system"] as const;
export const SUBSCRIPTION_STATUSES = ["active", "cancelled", "paused", "pending"] as const;
export const PROJECT_STATUSES = ["active", "done", "archived"] as const;
export const TASK_STATUSES = ["todo", "doing", "blocked", "done"] as const;
export const TASK_IMPACTS = ["revenue", "cost", "growth", "ops", "compliance"] as const;
export const CONTRIBUTION_KINDS = ["work", "capital", "expense_paid", "asset", "referral"] as const;
export const CONTENT_KINDS = ["free", "premium"] as const;
export const CONTENT_PLATFORMS = ["youtube", "premium_site", "class"] as const;
export const CONTENT_STATUSES = ["idea", "scripting", "recording", "editing", "published"] as const;
export const INSIGHT_SOURCES = ["rule", "ai"] as const;
export const INSIGHT_SEVERITIES = ["info", "warn", "critical"] as const;
export const INSIGHT_STATUSES = ["new", "acked", "actioned", "dismissed"] as const;
export const IDEA_SOURCES = ["human", "ai"] as const;
export const IDEA_CATEGORIES = ["revenue", "cost", "product", "marketing", "ops"] as const;
export const IDEA_STATUSES = ["suggested", "backlog", "testing", "won", "lost", "dropped"] as const;
export const IMPORT_KINDS = ["bank", "razorpay", "youtube"] as const;
export const GST_FILING_MODES = ["monthly", "qrmp"] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];
export type MemberType = (typeof MEMBER_TYPES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskImpact = (typeof TASK_IMPACTS)[number];
export type InsightStatus = (typeof INSIGHT_STATUSES)[number];
export type InsightSeverityValue = (typeof INSIGHT_SEVERITIES)[number];

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------
const NOW_SQL = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

const idColumn = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => newId());
const createdAt = () => text("created_at").notNull().default(NOW_SQL);
const updatedAt = () =>
  text("updated_at")
    .notNull()
    .default(NOW_SQL)
    .$onUpdate(() => new Date().toISOString());
const flag = (name: string, dflt: boolean) =>
  integer(name, { mode: "boolean" }).notNull().default(dflt);

/** `col IN ('a','b',...)`. A NULL column passes (CHECK treats NULL as satisfied). */
function oneOf(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const list = values.map((v) => `'${v.replaceAll("'", "''")}'`).join(", ");
  return sql`${column} in (${sql.raw(list)})`;
}

const DATE_GLOB = sql.raw("'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'");
const MONTH_GLOB = sql.raw("'[0-9][0-9][0-9][0-9]-[0-9][0-9]'");

// ---------------------------------------------------------------------------------------------
// Settings & people
// ---------------------------------------------------------------------------------------------
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  /** JSON-encoded value (always `JSON.stringify`-ed so that `null` is representable). */
  value: text("value").notNull(),
  updatedAt: updatedAt(),
});

export const members = sqliteTable(
  "members",
  {
    id: idColumn(),
    name: text("name").notNull(),
    /** Always lower-cased. */
    email: text("email").notNull().unique(),
    role: text("role", { enum: MEMBER_ROLES }).notNull(),
    type: text("type", { enum: MEMBER_TYPES }).notNull(),
    profitShareBp: integer("profit_share_bp").notNull().default(0),
    joinedOn: text("joined_on"),
    active: flag("active", true),
    createdAt: createdAt(),
  },
  (t) => [
    check("members_role_check", oneOf(t.role, MEMBER_ROLES)),
    check("members_type_check", oneOf(t.type, MEMBER_TYPES)),
    check("members_profit_share_bp_check", sql`${t.profitShareBp} between 0 and 10000`),
    check("members_email_lower_check", sql`${t.email} = lower(${t.email})`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Chart of accounts, counterparties, products
// ---------------------------------------------------------------------------------------------
export const accounts = sqliteTable(
  "accounts",
  {
    id: idColumn(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    type: text("type", { enum: ACCOUNT_TYPES }).notNull(),
    groupName: text("group_name").notNull(),
    isCash: flag("is_cash", false),
    gstRole: text("gst_role", { enum: GST_ROLES }),
    perMember: flag("per_member", false),
    active: flag("active", true),
    createdAt: createdAt(),
  },
  (t) => [
    check("accounts_type_check", oneOf(t.type, ACCOUNT_TYPES)),
    check("accounts_gst_role_check", oneOf(t.gstRole, GST_ROLES)),
  ],
);

export const counterparties = sqliteTable(
  "counterparties",
  {
    id: idColumn(),
    kind: text("kind", { enum: COUNTERPARTY_KINDS }).notNull(),
    name: text("name").notNull(),
    gstin: text("gstin"),
    stateCode: text("state_code"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [check("counterparties_kind_check", oneOf(t.kind, COUNTERPARTY_KINDS))],
);

export const products = sqliteTable(
  "products",
  {
    id: idColumn(),
    kind: text("kind", { enum: PRODUCT_KINDS }).notNull(),
    name: text("name").notNull(),
    pricePaise: integer("price_paise"),
    active: flag("active", true),
    createdAt: createdAt(),
  },
  (t) => [
    check("products_kind_check", oneOf(t.kind, PRODUCT_KINDS)),
    check("products_price_check", sql`${t.pricePaise} >= 0`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------------------------
export const journalEntries = sqliteTable(
  "journal_entries",
  {
    id: idColumn(),
    date: text("date").notNull(),
    memo: text("memo").notNull(),
    source: text("source", { enum: ENTRY_SOURCES }).notNull(),
    /** Idempotency key, e.g. `razorpay:payment:pay_123`. */
    externalRef: text("external_ref").unique(),
    counterpartyId: text("counterparty_id").references(() => counterparties.id),
    /** R2 object key of the receipt/invoice. */
    receiptKey: text("receipt_key"),
    /** Set on reversal entries; at most one reversal per entry. */
    reversesEntryId: text("reverses_entry_id").references((): AnySQLiteColumn => journalEntries.id),
    createdBy: text("created_by").references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("journal_entries_date_idx").on(t.date),
    uniqueIndex("journal_entries_reverses_uq").on(t.reversesEntryId),
    check("journal_entries_source_check", oneOf(t.source, ENTRY_SOURCES)),
    check("journal_entries_date_check", sql`${t.date} glob ${DATE_GLOB}`),
  ],
);

export const journalLines = sqliteTable(
  "journal_lines",
  {
    id: idColumn(),
    entryId: text("entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "cascade" }),
    /** Denormalised copy of the entry date, for indexed reporting. */
    date: text("date").notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    debitPaise: integer("debit_paise").notNull().default(0),
    creditPaise: integer("credit_paise").notNull().default(0),
    memberId: text("member_id").references(() => members.id),
    productId: text("product_id").references(() => products.id),
    gstRateBp: integer("gst_rate_bp"),
    memo: text("memo"),
  },
  (t) => [
    index("journal_lines_account_date_idx").on(t.accountId, t.date),
    index("journal_lines_date_idx").on(t.date),
    index("journal_lines_member_idx").on(t.memberId),
    index("journal_lines_product_idx").on(t.productId),
    index("journal_lines_entry_idx").on(t.entryId),
    check("journal_lines_debit_check", sql`${t.debitPaise} >= 0`),
    check("journal_lines_credit_check", sql`${t.creditPaise} >= 0`),
    check(
      "journal_lines_one_side_check",
      sql`(${t.debitPaise} > 0 and ${t.creditPaise} = 0) or (${t.creditPaise} > 0 and ${t.debitPaise} = 0)`,
    ),
    check("journal_lines_date_check", sql`${t.date} glob ${DATE_GLOB}`),
  ],
);

export const budgets = sqliteTable(
  "budgets",
  {
    id: idColumn(),
    /** `YYYY-MM` */
    month: text("month").notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    amountPaise: integer("amount_paise").notNull(),
  },
  (t) => [
    unique("budgets_month_account_uq").on(t.month, t.accountId),
    check("budgets_month_check", sql`${t.month} glob ${MONTH_GLOB}`),
    check("budgets_amount_check", sql`${t.amountPaise} >= 0`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Razorpay mirrors (no customer PII is stored)
// ---------------------------------------------------------------------------------------------
export const payments = sqliteTable(
  "payments",
  {
    id: idColumn(),
    razorpayPaymentId: text("razorpay_payment_id").notNull().unique(),
    orderId: text("order_id"),
    razorpaySubscriptionId: text("razorpay_subscription_id"),
    productId: text("product_id").references(() => products.id),
    amountPaise: integer("amount_paise").notNull(),
    feePaise: integer("fee_paise").notNull().default(0),
    taxPaise: integer("tax_paise").notNull().default(0),
    refundedPaise: integer("refunded_paise").notNull().default(0),
    currency: text("currency").notNull().default("INR"),
    /** Razorpay status: created | authorized | captured | refunded | failed. */
    status: text("status").notNull(),
    method: text("method"),
    capturedAt: text("captured_at"),
    settledAt: text("settled_at"),
    journalEntryId: text("journal_entry_id").references(() => journalEntries.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("payments_subscription_idx").on(t.razorpaySubscriptionId),
    index("payments_captured_idx").on(t.capturedAt),
    check(
      "payments_amounts_check",
      sql`${t.amountPaise} >= 0 and ${t.feePaise} >= 0 and ${t.taxPaise} >= 0 and ${t.refundedPaise} >= 0`,
    ),
  ],
);

export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: idColumn(),
    razorpaySubscriptionId: text("razorpay_subscription_id").notNull().unique(),
    planId: text("plan_id"),
    productId: text("product_id").references(() => products.id),
    status: text("status", { enum: SUBSCRIPTION_STATUSES }).notNull(),
    mrrPaise: integer("mrr_paise").notNull().default(0),
    startedAt: text("started_at"),
    cancelledAt: text("cancelled_at"),
    currentEnd: text("current_end"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("subscriptions_status_idx").on(t.status),
    check("subscriptions_status_check", oneOf(t.status, SUBSCRIPTION_STATUSES)),
    check("subscriptions_mrr_check", sql`${t.mrrPaise} >= 0`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Work
// ---------------------------------------------------------------------------------------------
export const projects = sqliteTable(
  "projects",
  {
    id: idColumn(),
    name: text("name").notNull(),
    productId: text("product_id").references(() => products.id),
    status: text("status", { enum: PROJECT_STATUSES }).notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [check("projects_status_check", oneOf(t.status, PROJECT_STATUSES))],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: idColumn(),
    projectId: text("project_id").references(() => projects.id),
    title: text("title").notNull(),
    description: text("description"),
    assigneeId: text("assignee_id").references(() => members.id),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("todo"),
    priority: integer("priority").notNull().default(3),
    impact: text("impact", { enum: TASK_IMPACTS }).notNull().default("ops"),
    dueOn: text("due_on"),
    estimateMinutes: integer("estimate_minutes"),
    /** `daily`, `weekly:<1-7, Mon=1>` or `monthly:<day 1-31>`. */
    recurrence: text("recurrence"),
    /**
     * Set on a task that was spawned by completing a recurring task. The UNIQUE index makes
     * "one successor per completed task" a database guarantee, however completions race or repeat.
     */
    recurringFromTaskId: text("recurs_from_task_id").references((): AnySQLiteColumn => tasks.id, {
      onDelete: "set null",
    }),
    completedAt: text("completed_at"),
    createdBy: text("created_by").references(() => members.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tasks_assignee_status_idx").on(t.assigneeId, t.status),
    index("tasks_due_idx").on(t.dueOn),
    uniqueIndex("tasks_recurs_from_uq").on(t.recurringFromTaskId),
    check("tasks_status_check", oneOf(t.status, TASK_STATUSES)),
    check("tasks_priority_check", sql`${t.priority} between 1 and 4`),
    check("tasks_impact_check", oneOf(t.impact, TASK_IMPACTS)),
  ],
);

export const workLogs = sqliteTable(
  "work_logs",
  {
    id: idColumn(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    date: text("date").notNull(),
    minutes: integer("minutes").notNull(),
    note: text("note"),
    deliverableUrl: text("deliverable_url"),
    createdAt: createdAt(),
  },
  (t) => [
    index("work_logs_member_date_idx").on(t.memberId, t.date),
    index("work_logs_date_idx").on(t.date),
    check("work_logs_minutes_check", sql`${t.minutes} > 0`),
    check("work_logs_date_check", sql`${t.date} glob ${DATE_GLOB}`),
  ],
);

export const contributions = sqliteTable(
  "contributions",
  {
    id: idColumn(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    kind: text("kind", { enum: CONTRIBUTION_KINDS }).notNull(),
    date: text("date").notNull(),
    valuePaise: integer("value_paise"),
    minutes: integer("minutes"),
    note: text("note"),
    journalEntryId: text("journal_entry_id").references(() => journalEntries.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("contributions_member_date_idx").on(t.memberId, t.date),
    check("contributions_kind_check", oneOf(t.kind, CONTRIBUTION_KINDS)),
  ],
);

// ---------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------
export const content = sqliteTable(
  "content",
  {
    id: idColumn(),
    kind: text("kind", { enum: CONTENT_KINDS }).notNull(),
    platform: text("platform", { enum: CONTENT_PLATFORMS }).notNull(),
    title: text("title").notNull(),
    productId: text("product_id").references(() => products.id),
    youtubeId: text("youtube_id").unique(),
    url: text("url"),
    creatorId: text("creator_id").references(() => members.id),
    editorId: text("editor_id").references(() => members.id),
    status: text("status", { enum: CONTENT_STATUSES }).notNull().default("idea"),
    /** Calendar date (`YYYY-MM-DD`, IST) of publication. */
    publishedAt: text("published_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("content_published_idx").on(t.publishedAt),
    check("content_kind_check", oneOf(t.kind, CONTENT_KINDS)),
    check("content_platform_check", oneOf(t.platform, CONTENT_PLATFORMS)),
    check("content_status_check", oneOf(t.status, CONTENT_STATUSES)),
  ],
);

export const contentMetricsDaily = sqliteTable(
  "content_metrics_daily",
  {
    contentId: text("content_id")
      .notNull()
      .references(() => content.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    views: integer("views").notNull().default(0),
    watchMinutes: integer("watch_minutes").notNull().default(0),
    subsGained: integer("subs_gained").notNull().default(0),
    siteClicks: integer("site_clicks").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.contentId, t.date] }),
    index("content_metrics_date_idx").on(t.date),
  ],
);

// ---------------------------------------------------------------------------------------------
// Analytics, insights, ideas
// ---------------------------------------------------------------------------------------------
export const kpiSnapshots = sqliteTable(
  "kpi_snapshots",
  {
    date: text("date").notNull(),
    metric: text("metric").notNull(),
    value: real("value"),
  },
  (t) => [primaryKey({ columns: [t.date, t.metric] })],
);

export const insights = sqliteTable(
  "insights",
  {
    id: idColumn(),
    source: text("source", { enum: INSIGHT_SOURCES }).notNull(),
    ruleId: text("rule_id"),
    severity: text("severity", { enum: INSIGHT_SEVERITIES }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    metrics: text("metrics", { mode: "json" }).$type<Record<string, number | null>>(),
    dedupeKey: text("dedupe_key").notNull().unique(),
    status: text("status", { enum: INSIGHT_STATUSES }).notNull().default("new"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    actedBy: text("acted_by").references(() => members.id),
  },
  (t) => [
    index("insights_status_idx").on(t.status, t.createdAt),
    check("insights_source_check", oneOf(t.source, INSIGHT_SOURCES)),
    check("insights_severity_check", oneOf(t.severity, INSIGHT_SEVERITIES)),
    check("insights_status_check", oneOf(t.status, INSIGHT_STATUSES)),
  ],
);

export const ideas = sqliteTable(
  "ideas",
  {
    id: idColumn(),
    title: text("title").notNull(),
    description: text("description"),
    source: text("source", { enum: IDEA_SOURCES }).notNull().default("human"),
    proposerId: text("proposer_id").references(() => members.id),
    category: text("category", { enum: IDEA_CATEGORIES }).notNull(),
    impact: integer("impact").notNull(),
    confidence: integer("confidence").notNull(),
    ease: integer("ease").notNull(),
    /** impact * confidence * ease (ICE-style), computed by SQLite. */
    score: integer("score").generatedAlwaysAs(sql`impact * confidence * ease`, { mode: "stored" }),
    expectedValuePaise: integer("expected_value_paise"),
    status: text("status", { enum: IDEA_STATUSES }).notNull().default("suggested"),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    result: text("result"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("ideas_score_idx").on(t.score),
    check("ideas_source_check", oneOf(t.source, IDEA_SOURCES)),
    check("ideas_category_check", oneOf(t.category, IDEA_CATEGORIES)),
    check("ideas_status_check", oneOf(t.status, IDEA_STATUSES)),
    check("ideas_impact_check", sql`${t.impact} between 1 and 10`),
    check("ideas_confidence_check", sql`${t.confidence} between 1 and 10`),
    check("ideas_ease_check", sql`${t.ease} between 1 and 10`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------
export const imports = sqliteTable(
  "imports",
  {
    id: idColumn(),
    kind: text("kind", { enum: IMPORT_KINDS }).notNull(),
    filename: text("filename"),
    rowCount: integer("row_count").notNull().default(0),
    createdBy: text("created_by").references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [check("imports_kind_check", oneOf(t.kind, IMPORT_KINDS))],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: idColumn(),
    actorMemberId: text("actor_member_id").references(() => members.id),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>(),
    at: text("at").notNull().default(NOW_SQL),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entity, t.entityId),
    index("audit_log_at_idx").on(t.at),
  ],
);

// ---------------------------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------------------------
export type Member = typeof members.$inferSelect;
export type NewMember = typeof members.$inferInsert;
export type AccountRow = typeof accounts.$inferSelect;
export type Counterparty = typeof counterparties.$inferSelect;
export type Product = typeof products.$inferSelect;
export type ImportRecord = typeof imports.$inferSelect;
export type JournalEntryRow = typeof journalEntries.$inferSelect;
export type JournalLineRow = typeof journalLines.$inferSelect;
export type BudgetRecord = typeof budgets.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type WorkLog = typeof workLogs.$inferSelect;
export type Contribution = typeof contributions.$inferSelect;
export type ContentRow = typeof content.$inferSelect;
export type ContentMetricRow = typeof contentMetricsDaily.$inferSelect;
export type Insight = typeof insights.$inferSelect;
export type Idea = typeof ideas.$inferSelect;
export type AuditLogRow = typeof auditLog.$inferSelect;
