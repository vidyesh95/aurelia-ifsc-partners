CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`group_name` text NOT NULL,
	`is_cash` integer DEFAULT false NOT NULL,
	`gst_role` text,
	`per_member` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "accounts_type_check" CHECK("accounts"."type" in ('asset', 'liability', 'equity', 'income', 'expense')),
	CONSTRAINT "accounts_gst_role_check" CHECK("accounts"."gst_role" in ('input_cgst', 'input_sgst', 'input_igst', 'output_cgst', 'output_sgst', 'output_igst'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_code_unique` ON `accounts` (`code`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_member_id` text,
	`action` text NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text,
	`details` text,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`actor_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`entity`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE TABLE `budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`month` text NOT NULL,
	`account_id` text NOT NULL,
	`amount_paise` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "budgets_month_check" CHECK("budgets"."month" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "budgets_amount_check" CHECK("budgets"."amount_paise" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `budgets_month_account_uq` ON `budgets` (`month`,`account_id`);--> statement-breakpoint
CREATE TABLE `content` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`platform` text NOT NULL,
	`title` text NOT NULL,
	`product_id` text,
	`youtube_id` text,
	`url` text,
	`creator_id` text,
	`editor_id` text,
	`status` text DEFAULT 'idea' NOT NULL,
	`published_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`creator_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`editor_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "content_kind_check" CHECK("content"."kind" in ('free', 'premium')),
	CONSTRAINT "content_platform_check" CHECK("content"."platform" in ('youtube', 'premium_site', 'class')),
	CONSTRAINT "content_status_check" CHECK("content"."status" in ('idea', 'scripting', 'recording', 'editing', 'published'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_youtube_id_unique` ON `content` (`youtube_id`);--> statement-breakpoint
CREATE INDEX `content_published_idx` ON `content` (`published_at`);--> statement-breakpoint
CREATE TABLE `content_metrics_daily` (
	`content_id` text NOT NULL,
	`date` text NOT NULL,
	`views` integer DEFAULT 0 NOT NULL,
	`watch_minutes` integer DEFAULT 0 NOT NULL,
	`subs_gained` integer DEFAULT 0 NOT NULL,
	`site_clicks` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`content_id`, `date`),
	FOREIGN KEY (`content_id`) REFERENCES `content`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `content_metrics_date_idx` ON `content_metrics_daily` (`date`);--> statement-breakpoint
CREATE TABLE `contributions` (
	`id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`value_paise` integer,
	`minutes` integer,
	`note` text,
	`journal_entry_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "contributions_kind_check" CHECK("contributions"."kind" in ('work', 'capital', 'expense_paid', 'asset', 'referral'))
);
--> statement-breakpoint
CREATE INDEX `contributions_member_date_idx` ON `contributions` (`member_id`,`date`);--> statement-breakpoint
CREATE TABLE `counterparties` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`gstin` text,
	`state_code` text,
	`notes` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "counterparties_kind_check" CHECK("counterparties"."kind" in ('vendor', 'customer', 'platform'))
);
--> statement-breakpoint
CREATE TABLE `ideas` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`source` text DEFAULT 'human' NOT NULL,
	`proposer_id` text,
	`category` text NOT NULL,
	`impact` integer NOT NULL,
	`confidence` integer NOT NULL,
	`ease` integer NOT NULL,
	`score` integer GENERATED ALWAYS AS (impact * confidence * ease) STORED,
	`expected_value_paise` integer,
	`status` text DEFAULT 'suggested' NOT NULL,
	`task_id` text,
	`result` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`proposer_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "ideas_source_check" CHECK("ideas"."source" in ('human', 'ai')),
	CONSTRAINT "ideas_category_check" CHECK("ideas"."category" in ('revenue', 'cost', 'product', 'marketing', 'ops')),
	CONSTRAINT "ideas_status_check" CHECK("ideas"."status" in ('suggested', 'backlog', 'testing', 'won', 'lost', 'dropped')),
	CONSTRAINT "ideas_impact_check" CHECK("ideas"."impact" between 1 and 10),
	CONSTRAINT "ideas_confidence_check" CHECK("ideas"."confidence" between 1 and 10),
	CONSTRAINT "ideas_ease_check" CHECK("ideas"."ease" between 1 and 10)
);
--> statement-breakpoint
CREATE INDEX `ideas_score_idx` ON `ideas` (`score`);--> statement-breakpoint
CREATE TABLE `imports` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`filename` text,
	`row_count` integer DEFAULT 0 NOT NULL,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "imports_kind_check" CHECK("imports"."kind" in ('bank', 'razorpay', 'youtube'))
);
--> statement-breakpoint
CREATE TABLE `insights` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`rule_id` text,
	`severity` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`metrics` text,
	`dedupe_key` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`acted_by` text,
	FOREIGN KEY (`acted_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "insights_source_check" CHECK("insights"."source" in ('rule', 'ai')),
	CONSTRAINT "insights_severity_check" CHECK("insights"."severity" in ('info', 'warn', 'critical')),
	CONSTRAINT "insights_status_check" CHECK("insights"."status" in ('new', 'acked', 'actioned', 'dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `insights_dedupe_key_unique` ON `insights` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `insights_status_idx` ON `insights` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`memo` text NOT NULL,
	`source` text NOT NULL,
	`external_ref` text,
	`counterparty_id` text,
	`receipt_key` text,
	`reverses_entry_id` text,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`counterparty_id`) REFERENCES `counterparties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "journal_entries_source_check" CHECK("journal_entries"."source" in ('manual', 'razorpay', 'import', 'youtube', 'system')),
	CONSTRAINT "journal_entries_date_check" CHECK("journal_entries"."date" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `journal_entries_external_ref_unique` ON `journal_entries` (`external_ref`);--> statement-breakpoint
CREATE INDEX `journal_entries_date_idx` ON `journal_entries` (`date`);--> statement-breakpoint
CREATE UNIQUE INDEX `journal_entries_reverses_uq` ON `journal_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE TABLE `journal_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`date` text NOT NULL,
	`account_id` text NOT NULL,
	`debit_paise` integer DEFAULT 0 NOT NULL,
	`credit_paise` integer DEFAULT 0 NOT NULL,
	`member_id` text,
	`product_id` text,
	`gst_rate_bp` integer,
	`memo` text,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "journal_lines_debit_check" CHECK("journal_lines"."debit_paise" >= 0),
	CONSTRAINT "journal_lines_credit_check" CHECK("journal_lines"."credit_paise" >= 0),
	CONSTRAINT "journal_lines_one_side_check" CHECK(("journal_lines"."debit_paise" > 0 and "journal_lines"."credit_paise" = 0) or ("journal_lines"."credit_paise" > 0 and "journal_lines"."debit_paise" = 0)),
	CONSTRAINT "journal_lines_date_check" CHECK("journal_lines"."date" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE INDEX `journal_lines_account_date_idx` ON `journal_lines` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `journal_lines_date_idx` ON `journal_lines` (`date`);--> statement-breakpoint
CREATE INDEX `journal_lines_member_idx` ON `journal_lines` (`member_id`);--> statement-breakpoint
CREATE INDEX `journal_lines_product_idx` ON `journal_lines` (`product_id`);--> statement-breakpoint
CREATE INDEX `journal_lines_entry_idx` ON `journal_lines` (`entry_id`);--> statement-breakpoint
CREATE TABLE `kpi_snapshots` (
	`date` text NOT NULL,
	`metric` text NOT NULL,
	`value` real,
	PRIMARY KEY(`date`, `metric`)
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`type` text NOT NULL,
	`profit_share_bp` integer DEFAULT 0 NOT NULL,
	`joined_on` text,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "members_role_check" CHECK("members"."role" in ('owner', 'partner', 'member', 'viewer')),
	CONSTRAINT "members_type_check" CHECK("members"."type" in ('partner', 'employee', 'contractor')),
	CONSTRAINT "members_profit_share_bp_check" CHECK("members"."profit_share_bp" between 0 and 10000),
	CONSTRAINT "members_email_lower_check" CHECK("members"."email" = lower("members"."email"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_email_unique` ON `members` (`email`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`razorpay_payment_id` text NOT NULL,
	`order_id` text,
	`razorpay_subscription_id` text,
	`product_id` text,
	`amount_paise` integer NOT NULL,
	`fee_paise` integer DEFAULT 0 NOT NULL,
	`tax_paise` integer DEFAULT 0 NOT NULL,
	`refunded_paise` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`status` text NOT NULL,
	`method` text,
	`captured_at` text,
	`settled_at` text,
	`journal_entry_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "payments_amounts_check" CHECK("payments"."amount_paise" >= 0 and "payments"."fee_paise" >= 0 and "payments"."tax_paise" >= 0 and "payments"."refunded_paise" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payments_razorpay_payment_id_unique` ON `payments` (`razorpay_payment_id`);--> statement-breakpoint
CREATE INDEX `payments_subscription_idx` ON `payments` (`razorpay_subscription_id`);--> statement-breakpoint
CREATE INDEX `payments_captured_idx` ON `payments` (`captured_at`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`price_paise` integer,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "products_kind_check" CHECK("products"."kind" in ('course', 'plan', 'live_class', 'channel', 'other')),
	CONSTRAINT "products_price_check" CHECK("products"."price_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`product_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "projects_status_check" CHECK("projects"."status" in ('active', 'done', 'archived'))
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`razorpay_subscription_id` text NOT NULL,
	`plan_id` text,
	`product_id` text,
	`status` text NOT NULL,
	`mrr_paise` integer DEFAULT 0 NOT NULL,
	`started_at` text,
	`cancelled_at` text,
	`current_end` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "subscriptions_status_check" CHECK("subscriptions"."status" in ('active', 'cancelled', 'paused', 'pending')),
	CONSTRAINT "subscriptions_mrr_check" CHECK("subscriptions"."mrr_paise" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscriptions_razorpay_subscription_id_unique` ON `subscriptions` (`razorpay_subscription_id`);--> statement-breakpoint
CREATE INDEX `subscriptions_status_idx` ON `subscriptions` (`status`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text,
	`assignee_id` text,
	`status` text DEFAULT 'todo' NOT NULL,
	`priority` integer DEFAULT 3 NOT NULL,
	`impact` text DEFAULT 'ops' NOT NULL,
	`due_on` text,
	`estimate_minutes` integer,
	`recurrence` text,
	`completed_at` text,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignee_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tasks_status_check" CHECK("tasks"."status" in ('todo', 'doing', 'blocked', 'done')),
	CONSTRAINT "tasks_priority_check" CHECK("tasks"."priority" between 1 and 4),
	CONSTRAINT "tasks_impact_check" CHECK("tasks"."impact" in ('revenue', 'cost', 'growth', 'ops', 'compliance'))
);
--> statement-breakpoint
CREATE INDEX `tasks_assignee_status_idx` ON `tasks` (`assignee_id`,`status`);--> statement-breakpoint
CREATE INDEX `tasks_due_idx` ON `tasks` (`due_on`);--> statement-breakpoint
CREATE TABLE `work_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`task_id` text,
	`date` text NOT NULL,
	`minutes` integer NOT NULL,
	`note` text,
	`deliverable_url` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "work_logs_minutes_check" CHECK("work_logs"."minutes" > 0),
	CONSTRAINT "work_logs_date_check" CHECK("work_logs"."date" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE INDEX `work_logs_member_date_idx` ON `work_logs` (`member_id`,`date`);--> statement-breakpoint
CREATE INDEX `work_logs_date_idx` ON `work_logs` (`date`);