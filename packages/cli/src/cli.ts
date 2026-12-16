import { formatINR, fyOf, todayIST } from "@aurelia/core";
import { defineCommand, type CommandDef } from "citty";
import Papa from "papaparse";
import { ValidationError } from "./errors.ts";
import {
  formatDigest,
  formatEntryResult,
  formatImportCounts,
  formatKpis,
  formatMe,
  formatPnl,
  formatTasks,
} from "./format.ts";
import {
  buildExpenseBody,
  buildIdeaBody,
  buildMemberMoneyBody,
  buildIncomeBody,
  buildInsightBody,
  buildWorkLogBody,
  normalizeAmount,
  type EntryFlags,
  type MemberMoneyFlags,
} from "./mapping.ts";
import { execute, type Deps } from "./runtime.ts";
import type { DigestReport } from "./format.ts";
import type {
  EntryResult,
  ImportResult,
  InsightResult,
  KpiReport,
  Me,
  PnlReport,
  Task,
} from "./types.ts";

const globalArgs = {
  json: { type: "boolean", description: "Print raw JSON (for scripts and Claude Code)" },
  verbose: {
    type: "boolean",
    description: "Log requests and responses to stderr (secrets redacted)",
  },
  "base-url": {
    type: "string",
    description: "Ops dashboard URL (default: $OPS_BASE_URL or http://localhost:5173)",
    valueHint: "url",
  },
} as const;

const entryArgs = {
  ...globalArgs,
  amount: {
    type: "string",
    description: "Amount in rupees, e.g. 11800 or 1180.50",
    required: true,
  },
  category: { type: "string", description: "Category alias or 4-digit account code" },
  memo: { type: "string", description: "What this was for", required: true },
  gst: { type: "string", description: "GST rate in percent: 0, 5, 18 or 40", valueHint: "percent" },
  excl: { type: "boolean", description: "Amount excludes GST (default: amount includes GST)" },
  date: { type: "string", description: "Entry date, YYYY-MM-DD (default: today IST)" },
  inter: { type: "boolean", description: "Inter-state supply (IGST) instead of CGST+SGST" },
  ref: {
    type: "string",
    description: "External reference; re-running with the same ref is a no-op",
  },
} as const;

type Cmd = CommandDef<any>;

export function buildCli(deps: Deps): Cmd {
  const whoami = defineCommand({
    meta: { name: "whoami", description: "Show the member the API token authenticates as" },
    args: globalArgs,
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const me = await ctx.client.get<Me>("/api/me");
        ctx.print(me, () => formatMe(me));
      }),
  });

  const pnl = defineCommand({
    meta: { name: "pnl", description: "Monthly profit & loss for a financial year" },
    args: {
      ...globalArgs,
      fy: { type: "string", description: "Financial year, e.g. 2026-27 (default: current)" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const fy = args.fy?.trim() || fyOf(todayIST(deps.now()));
        if (!/^\d{4}-\d{2}$/.test(fy)) {
          throw new ValidationError(`Invalid --fy "${fy}": expected e.g. 2026-27`);
        }
        const report = await ctx.client.get<PnlReport>("/api/reports/pnl", { fy });
        ctx.print(report, () => formatPnl(report));
      }),
  });

  const kpis = defineCommand({
    meta: { name: "kpis", description: "Key business metrics with explanations" },
    args: globalArgs,
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const report = await ctx.client.get<KpiReport>("/api/reports/kpis");
        ctx.print(report, () => formatKpis(report));
      }),
  });

  const digest = defineCommand({
    meta: {
      name: "digest",
      description: "Aggregates-only business digest (KPIs, monthly net, costs, ideas, insights)",
    },
    args: globalArgs,
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const report = await ctx.client.get<DigestReport>("/api/reports/digest");
        ctx.print(report, () => formatDigest(report));
      }),
  });

  const report = defineCommand({
    meta: { name: "report", description: "Financial reports" },
    subCommands: { pnl, kpis, digest },
  });

  const addExpense = defineCommand({
    meta: { name: "expense", description: "Record an expense" },
    args: {
      ...entryArgs,
      category: {
        type: "string",
        required: true,
        description:
          "software|production|equipment|cloudflare|hosting|ads|marketing|contractors|salaries|fees|compliance|bank|other, or a 4-digit code",
      },
      "paid-by": {
        type: "string",
        description: 'Who paid: "business" (default) or a member email (reimbursable)',
        valueHint: "business|email",
      },
      itc: {
        type: "boolean",
        default: true,
        description: "Claim GST input credit",
        negativeDescription: "Do not claim GST input credit",
      },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const flags = toEntryFlags(args);
        const body = buildExpenseBody(flags, deps.now());
        const result = await ctx.client.post<EntryResult>("/api/entries/expense", body);
        ctx.print(result, () =>
          formatEntryResult(
            "expense",
            result,
            entrySummary(body.amountRupees, body.expenseAccount, body.memo),
          ),
        );
      }),
  });

  const addIncome = defineCommand({
    meta: { name: "income", description: "Record income" },
    args: {
      ...entryArgs,
      category: {
        type: "string",
        required: true,
        description:
          "subscriptions|one-time|live|adsense|sponsorship|affiliate|other, or a 4-digit code",
      },
      product: { type: "string", description: "Product id this income belongs to" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildIncomeBody(toEntryFlags(args), deps.now());
        const result = await ctx.client.post<EntryResult>("/api/entries/income", body);
        ctx.print(result, () =>
          formatEntryResult(
            "income",
            result,
            entrySummary(body.amountRupees, body.revenueAccount, body.memo),
          ),
        );
      }),
  });

  const memberMoneyArgs = {
    ...globalArgs,
    member: {
      type: "string",
      description: "Email of the partner",
      required: true,
      valueHint: "email",
    },
    amount: {
      type: "string",
      description: "Amount in rupees, e.g. 50000 or 1180.50",
      required: true,
    },
    memo: { type: "string", description: "What this was for (optional)" },
    date: { type: "string", description: "Entry date, YYYY-MM-DD (default: today IST)" },
    ref: {
      type: "string",
      description: "External reference; re-running with the same ref is a no-op",
    },
  } as const;

  const addCapital = defineCommand({
    meta: { name: "capital", description: "Record capital a partner put into the business" },
    args: memberMoneyArgs,
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildMemberMoneyBody(toMemberMoneyFlags(args), deps.now());
        const result = await ctx.client.post<EntryResult>("/api/entries/capital", body);
        ctx.print(result, () => formatEntryResult("capital", result, memberMoneySummary(body)));
      }),
  });

  const addDrawing = defineCommand({
    meta: { name: "drawing", description: "Record money a partner took out of the business" },
    args: memberMoneyArgs,
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildMemberMoneyBody(toMemberMoneyFlags(args), deps.now());
        const result = await ctx.client.post<EntryResult>("/api/entries/drawing", body);
        ctx.print(result, () => formatEntryResult("drawing", result, memberMoneySummary(body)));
      }),
  });

  const addIdea = defineCommand({
    meta: { name: "idea", description: "Record a prioritised improvement idea" },
    args: {
      ...globalArgs,
      title: { type: "string", description: "Short title", required: true },
      description: { type: "string", description: "What and why", required: true },
      category: {
        type: "string",
        required: true,
        description: "revenue|cost|product|marketing|ops",
      },
      impact: { type: "string", description: "Impact score, 1-10", required: true },
      confidence: { type: "string", description: "Confidence score, 1-10", required: true },
      ease: { type: "string", description: "Ease score, 1-10 (10 = easiest)", required: true },
      "expected-monthly": {
        type: "string",
        description: "Expected monthly benefit in rupees, e.g. 25000",
        valueHint: "rupees",
      },
      source: { type: "string", description: "Who proposed it: human (default) or ai" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildIdeaBody({
          title: str(args.title),
          description: str(args.description),
          category: str(args.category),
          impact: str(args.impact),
          confidence: str(args.confidence),
          ease: str(args.ease),
          expectedMonthly: str(args["expected-monthly"]),
          source: str(args.source),
        });
        const result = await ctx.client.post<{ id: string }>("/api/ideas", body);
        ctx.print(result, () => `Recorded idea: ${body.title}\nIdea: ${result.id}`);
      }),
  });

  const addInsight = defineCommand({
    meta: { name: "insight", description: "Record an insight for the team" },
    args: {
      ...globalArgs,
      title: { type: "string", description: "Short title", required: true },
      body: { type: "string", description: "Details", required: true },
      severity: { type: "string", description: "info (default), warn or critical" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildInsightBody({
          title: str(args.title),
          body: str(args.body),
          severity: str(args.severity),
        });
        const result = await ctx.client.post<InsightResult>("/api/insights", body);
        ctx.print(result, () =>
          result.created === 0
            ? `Insight already exists; nothing created: ${body.title}`
            : `Recorded ${body.severity} insight: ${body.title}`,
        );
      }),
  });

  const add = defineCommand({
    meta: {
      name: "add",
      description: "Add a ledger entry, partner capital or drawing, idea or insight",
    },
    subCommands: {
      expense: addExpense,
      income: addIncome,
      capital: addCapital,
      drawing: addDrawing,
      idea: addIdea,
      insight: addInsight,
    },
  });

  const logWork = defineCommand({
    meta: { name: "log-work", description: "Log time worked" },
    args: {
      ...globalArgs,
      hours: { type: "string", description: "Hours worked, e.g. 1.5 (or use --minutes)" },
      minutes: { type: "string", description: "Minutes worked, e.g. 90 (or use --hours)" },
      note: { type: "string", description: "What you did", required: true },
      task: { type: "string", description: "Task id" },
      url: { type: "string", description: "Link to the deliverable" },
      date: { type: "string", description: "Date worked, YYYY-MM-DD (default: today IST)" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const body = buildWorkLogBody(
          {
            hours: args.hours,
            minutes: args.minutes,
            note: args.note,
            task: args.task,
            url: args.url,
            date: args.date,
          },
          deps.now(),
        );
        const result = await ctx.client.post<{ id: string }>("/api/work-logs", body);
        ctx.print(
          result,
          () => `Logged ${body.minutes} min on ${body.date}\nWork log: ${result.id}`,
        );
      }),
  });

  const tasks = defineCommand({
    meta: { name: "tasks", description: "List tasks (open and assigned to you by default)" },
    args: {
      ...globalArgs,
      all: { type: "boolean", description: "Include closed tasks" },
      everyone: { type: "boolean", description: "Include tasks assigned to anyone" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const list = await ctx.client.get<Task[]>("/api/tasks", {
          status: args.all ? "all" : "open",
          assignee: args.everyone ? "all" : "me",
        });
        ctx.print(list, () => formatTasks(list));
      }),
  });

  const importRazorpay = defineCommand({
    meta: { name: "razorpay", description: "Import a Razorpay settlement/payments CSV" },
    args: {
      ...globalArgs,
      file: { type: "positional", description: "Path to the CSV file", required: true },
      yes: { type: "boolean", description: "Import without asking for confirmation" },
    },
    run: ({ args }) =>
      execute(deps, args, async (ctx) => {
        const path = String(args.file);
        let csv: string;
        try {
          csv = await deps.readFile(path);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new ValidationError(`Cannot read ${path}: ${reason}`);
        }
        const parsed = Papa.parse(csv, { header: true, skipEmptyLines: true });
        if (parsed.data.length === 0) throw new ValidationError(`${path} has no data rows`);

        const dry = await ctx.client.postText<ImportResult>(
          "/api/imports/razorpay",
          csv,
          "text/csv",
          { dryRun: "1" },
        );
        ctx.info(`Dry run for ${path}\n${formatImportCounts(dry, true)}`);

        if (dry.toCreate === 0) {
          ctx.print(dry, () => "Nothing new to import.");
          return;
        }
        let proceed = Boolean(args.yes);
        if (!proceed && deps.stdinIsTTY && !ctx.json) {
          proceed = await deps.confirm(`Import ${dry.toCreate} new rows? [y/N] `);
        }
        if (!proceed) {
          ctx.print(dry, () =>
            deps.stdinIsTTY
              ? "Aborted; nothing imported."
              : "Dry run only. Re-run with --yes to import.",
          );
          return;
        }
        // The server commits a few rows per request (Workers free-plan limits); follow `next`.
        let created = 0;
        let offset: number | null = 0;
        while (offset !== null) {
          const slice: ImportResult = await ctx.client.postText<ImportResult>(
            "/api/imports/razorpay",
            csv,
            "text/csv",
            { offset: String(offset) },
          );
          created += slice.created;
          offset = typeof slice.next === "number" ? slice.next : null;
          if (offset !== null)
            ctx.info(`Imported ${created} so far (${offset}/${slice.rows} rows)`);
        }
        const result: ImportResult = { ...dry, created };
        ctx.print(result, () => `Imported.\n${formatImportCounts(result, false)}`);
      }),
  });

  const importCmd = defineCommand({
    meta: { name: "import", description: "Bulk imports" },
    subCommands: { razorpay: importRazorpay },
  });

  return defineCommand({
    meta: {
      name: "ops",
      description: "Query and update the Aurelia business books via the ops dashboard API",
    },
    subCommands: {
      whoami,
      report,
      add,
      "log-work": logWork,
      tasks,
      import: importCmd,
    },
  });
}

function str(v: unknown): string | undefined {
  return v === undefined ? undefined : String(v);
}

function toEntryFlags(args: Record<string, unknown>): EntryFlags {
  return {
    amount: str(args.amount),
    category: str(args.category),
    memo: str(args.memo),
    gst: str(args.gst),
    excl: Boolean(args.excl),
    paidBy: str(args["paid-by"]),
    date: str(args.date),
    inter: Boolean(args.inter),
    itc: args.itc === false ? false : true,
    ref: str(args.ref),
    product: str(args.product),
  };
}

function toMemberMoneyFlags(args: Record<string, unknown>): MemberMoneyFlags {
  return {
    member: str(args.member),
    amount: str(args.amount),
    memo: str(args.memo),
    date: str(args.date),
    ref: str(args.ref),
  };
}

function memberMoneySummary(body: { memberEmail: string; amountRupees: string; memo?: string }) {
  const paise = normalizeAmount(body.amountRupees).paise;
  return `${formatINR(paise)} ${body.memo ? `"${body.memo}" ` : ""}(${body.memberEmail})`;
}

function entrySummary(amountRupees: string, account: string, memo: string): string {
  const paise = normalizeAmount(amountRupees).paise;
  return `${formatINR(paise)} to ${account} "${memo}"`;
}
