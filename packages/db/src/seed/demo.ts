/**
 * FAKE DEMO DATA - local development only.
 *
 * Everything here is invented: names, emails, amounts, Razorpay ids. It exists so the dashboard
 * has something to show on a fresh local database. NEVER run this against production.
 *
 * Output is deterministic for a given `asOf` (seeded PRNG, all dates relative to `asOf`), uses
 * deterministic ids (`demo_*`) and `INSERT OR IGNORE`, so re-running is harmless. Journal
 * entries come from the core builders, so each one is balanced by construction.
 */
import {
  ACCOUNT_CODES as A,
  addDays,
  addMonths,
  assertBalanced,
  capitalIn,
  daysBetween,
  drawing,
  expense,
  income,
  makeDate,
  monthKey,
  monthsBetween,
  parseMonthKey,
  razorpayPayment,
  razorpaySettlement,
  reimburse,
  todayIST,
  type EntryDraft,
} from "@aurelia/core";
import { accountsSeedSql } from "./accounts.india.ts";
import { insertSql, sqlJson, sqlStr } from "./sql.ts";

const MONTHS_OF_HISTORY = 8;
const rupees = (n: number): number => Math.round(n * 100);

/** mulberry32: tiny, fast, good enough for fake data. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const M = {
  a: "demo_member_a",
  b: "demo_member_b",
  c: "demo_member_c",
} as const;
const P = {
  course: "demo_product_course",
  basic: "demo_product_basic",
  pro: "demo_product_pro",
} as const;
const CP = { studio: "demo_cp_studio", gateway: "demo_cp_gateway" } as const;

export interface DemoEntry {
  id: string;
  draft: EntryDraft;
  createdBy: string | null;
}

export interface DemoSeed {
  asOf: string;
  sql: string;
  entries: DemoEntry[];
}

function daysInMonth(key: string): number {
  const { year, month } = parseMonthKey(key);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

export function buildDemoSeed(asOf: string = todayIST()): DemoSeed {
  const rand = prng(20260101);
  const between = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
  const roundTo = (n: number, step: number): number => Math.round(n / step) * step;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

  const currentMonth = monthKey(asOf);
  const months = monthsBetween(addMonths(currentMonth, -(MONTHS_OF_HISTORY - 1)), currentMonth);
  const firstDay = makeDate(parseMonthKey(months[0]!).year, parseMonthKey(months[0]!).month, 1);
  /** Day `day` of month `key`, or null when that day is still in the future. */
  const dateIn = (key: string, day: number): string | null => {
    const { year, month } = parseMonthKey(key);
    const date = makeDate(year, month, Math.min(day, daysInMonth(key)));
    return date <= asOf ? date : null;
  };

  const out: string[] = [
    "-- FAKE DEMO DATA - local development only. Do NOT run against production.",
    `-- Generated for as-of ${asOf}. Deterministic: same input, same output.`,
    "-- Includes the (idempotent) India chart of accounts so it can be applied to an empty database.",
    "",
    accountsSeedSql().trimEnd(),
    "",
  ];
  const emit = (table: string, row: Record<string, string | number | boolean | null>): void => {
    out.push(insertSql(table, row, { orIgnore: true }));
  };
  /** Multi-row insert in groups, keeping each statement well under D1's 100 KB limit. */
  const emitMany = (
    table: string,
    rows: Array<Record<string, string | number | boolean | null>>,
    perStatement = 20,
  ): void => {
    for (let i = 0; i < rows.length; i += perStatement) {
      const part = rows.slice(i, i + perStatement);
      const cols = Object.keys(part[0]!);
      const values = part.map(
        (r) =>
          `(${cols
            .map((c) => {
              const v = r[c];
              if (v === null || v === undefined) return "NULL";
              if (typeof v === "number") return String(v);
              if (typeof v === "boolean") return v ? "1" : "0";
              return sqlStr(v);
            })
            .join(", ")})`,
      );
      out.push(
        `INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES\n  ${values.join(",\n  ")};`,
      );
    }
  };

  // --- Settings -----------------------------------------------------------------------------
  out.push("-- Settings");
  out.push(
    `UPDATE settings SET value = ${sqlJson("Demo Business (FAKE)")} WHERE key = 'business_name';`,
  );
  out.push(`UPDATE settings SET value = ${sqlJson("29")} WHERE key = 'home_state_code';`);

  // --- People, products, counterparties -------------------------------------------------------
  out.push("", "-- Members (fake)");
  emit("members", {
    id: M.a,
    name: "Demo Founder A",
    email: "demo.founder.a@example.com",
    role: "owner",
    type: "partner",
    profit_share_bp: 5000,
    joined_on: firstDay,
    active: true,
  });
  emit("members", {
    id: M.b,
    name: "Demo Founder B",
    email: "demo.founder.b@example.com",
    role: "partner",
    type: "partner",
    profit_share_bp: 5000,
    joined_on: firstDay,
    active: true,
  });
  emit("members", {
    id: M.c,
    name: "Demo Contractor C",
    email: "demo.contractor.c@example.com",
    role: "member",
    type: "contractor",
    profit_share_bp: 0,
    joined_on: addDays(firstDay, 20),
    active: true,
  });

  out.push("", "-- Products (fake)");
  emit("products", {
    id: P.course,
    kind: "course",
    name: "Demo Course: Spoken English Basics",
    price_paise: rupees(4999),
    active: true,
  });
  emit("products", {
    id: P.basic,
    kind: "plan",
    name: "Demo Membership (monthly)",
    price_paise: rupees(499),
    active: true,
  });
  emit("products", {
    id: P.pro,
    kind: "plan",
    name: "Demo Pro Plan (monthly)",
    price_paise: rupees(999),
    active: true,
  });
  emit("counterparties", {
    id: CP.studio,
    kind: "vendor",
    name: "Demo Editing Studio",
    notes: "Fake vendor",
  });
  emit("counterparties", {
    id: CP.gateway,
    kind: "platform",
    name: "Demo Payment Gateway",
    notes: "Fake platform",
  });

  // --- Journal --------------------------------------------------------------------------------
  const drafts: Array<{ draft: EntryDraft; createdBy: string | null }> = [];
  const add = (draft: EntryDraft | null, createdBy: string | null = M.a): void => {
    if (draft) drafts.push({ draft, createdBy });
  };
  const biz = { kind: "business" } as const;
  const common = { gstRegistered: false, amountIncludesGst: false } as const;
  const spend = (
    date: string | null,
    memo: string,
    amount: number,
    expenseAccount: string,
    extra: {
      productId?: string;
      counterpartyId?: string;
      paidBy?: Parameters<typeof expense>[0]["paidBy"];
    } = {},
  ): EntryDraft | null =>
    date === null
      ? null
      : expense({
          ...common,
          date,
          memo,
          amount,
          claimInputCredit: false,
          expenseAccount,
          paidBy: extra.paidBy ?? biz,
          ...(extra.productId ? { productId: extra.productId } : {}),
          ...(extra.counterpartyId ? { counterpartyId: extra.counterpartyId } : {}),
        });
  const earn = (
    date: string | null,
    memo: string,
    amount: number,
    revenueAccount: string,
    extra: { productId?: string; source?: "manual" | "youtube"; externalRef?: string } = {},
  ): EntryDraft | null =>
    date === null
      ? null
      : income({
          ...common,
          date,
          memo,
          amount,
          revenueAccount,
          ...(extra.productId ? { productId: extra.productId } : {}),
          ...(extra.source ? { source: extra.source } : {}),
          ...(extra.externalRef ? { externalRef: extra.externalRef } : {}),
        });

  // Capital, a personal expense and its reimbursement, a drawing.
  add(capitalIn({ date: addDays(firstDay, 1), memberId: M.a, amount: rupees(300000) }), M.a);
  add(capitalIn({ date: addDays(firstDay, 1), memberId: M.b, amount: rupees(300000) }), M.b);
  const topUpDate = dateIn(months[3]!, 6);
  if (topUpDate)
    add(
      capitalIn({ date: topUpDate, memberId: M.b, amount: rupees(50000), memo: "Capital top-up" }),
      M.b,
    );
  const lensDate = dateIn(months[1]!, 9);
  add(
    spend(
      lensDate,
      "Camera lens (paid personally by Demo Founder A)",
      rupees(42000),
      A.EXP_EQUIPMENT,
      {
        paidBy: { kind: "member", memberId: M.a },
      },
    ),
  );
  const reimburseDate = dateIn(months[3]!, 14);
  if (reimburseDate) {
    add(
      reimburse({
        date: reimburseDate,
        memberId: M.a,
        amount: rupees(42000),
        memo: "Reimburse camera lens",
      }),
    );
  }
  const micDate = dateIn(months[months.length - 2] ?? months[0]!, 18);
  add(
    spend(
      micDate,
      "Microphone (paid personally by Demo Founder B)",
      rupees(6500),
      A.EXP_EQUIPMENT,
      {
        paidBy: { kind: "member", memberId: M.b },
      },
    ),
    M.b,
  );
  const drawDate = dateIn(months[months.length - 2] ?? months[0]!, 26);
  if (drawDate) add(drawing({ date: drawDate, memberId: M.a, amount: rupees(20000) }));

  // Monthly income and expenses.
  months.forEach((key, i) => {
    add(
      earn(
        dateIn(key, 21),
        `YouTube AdSense ${key}`,
        roundTo(rupees(15000 + i * 3000 + between(0, 4000)), 100),
        A.REV_ADSENSE,
        {
          source: "youtube",
          externalRef: `youtube:adsense:${key}`,
        },
      ),
    );
    add(
      earn(
        dateIn(key, 9),
        "Live class: spoken English workshop",
        roundTo(rupees(between(9000, 18000)), 100),
        A.REV_LIVE_CLASSES,
        { productId: P.pro },
      ),
    );
    add(
      earn(
        dateIn(key, 24),
        "Live class: interview practice",
        roundTo(rupees(between(9000, 18000)), 100),
        A.REV_LIVE_CLASSES,
        { productId: P.pro },
      ),
    );
    if (i === 4)
      add(earn(dateIn(key, 15), "Sponsorship: Demo Brand X", rupees(50000), A.REV_SPONSORSHIPS));
    if (i === 6)
      add(earn(dateIn(key, 15), "Sponsorship: Demo Brand Y", rupees(35000), A.REV_SPONSORSHIPS));
    add(
      earn(
        dateIn(key, 27),
        "Affiliate payout (demo)",
        roundTo(rupees(between(1500, 4000)), 100),
        A.REV_AFFILIATE,
      ),
    );

    add(
      spend(
        dateIn(key, 5),
        "Contractor: Demo Contractor C (editing)",
        rupees(25000),
        A.EXP_CONTRACTORS,
        { counterpartyId: CP.studio },
      ),
    );
    add(
      spend(
        dateIn(key, 12),
        "Video production: shoot and props",
        roundTo(rupees(between(8000, 14000)), 100),
        A.EXP_VIDEO_PRODUCTION,
      ),
    );
    add(
      spend(
        dateIn(key, 3),
        "Software and SaaS subscriptions",
        roundTo(rupees(4000 + i * 500 + between(0, 500)), 100),
        A.EXP_SOFTWARE,
      ),
    );
    add(
      spend(
        dateIn(key, 2),
        "Cloudflare and domains",
        roundTo(rupees(between(1200, 1800)), 100),
        A.EXP_HOSTING,
      ),
    );
    add(
      spend(
        dateIn(key, 10),
        "Ads: YouTube and Instagram",
        roundTo(rupees(between(12000, 24000)), 100),
        A.EXP_ADS_MARKETING,
        { productId: P.basic },
      ),
    );
    add(spend(dateIn(key, 8), "CA monthly retainer", rupees(3000), A.EXP_COMPLIANCE));
    add(spend(dateIn(key, 28), "Bank charges", rupees(between(250, 600)), A.EXP_BANK_CHARGES));
  });

  // Subscriptions and Razorpay payments.
  interface DemoSub {
    n: number;
    product: typeof P.basic | typeof P.pro;
    plan: string;
    price: number;
    status: "active" | "cancelled" | "paused";
    startedOn: string;
    cancelledOn: string | null;
  }
  const subs: DemoSub[] = [];
  const spanDays = Math.max(10, daysBetween(firstDay, asOf) - 3);
  for (let n = 1; n <= 28; n++) {
    const startedOn = addDays(firstDay, Math.floor(Math.sqrt(rand()) * spanDays));
    const pro = rand() < 0.4;
    const roll = rand();
    let status: DemoSub["status"] = "active";
    let cancelledOn: string | null = null;
    if (roll < 0.18) {
      const candidate = addDays(startedOn, between(30, 100));
      if (candidate <= asOf) {
        status = "cancelled";
        cancelledOn = candidate;
      }
    } else if (roll < 0.22) {
      status = "paused";
    }
    subs.push({
      n,
      product: pro ? P.pro : P.basic,
      plan: pro ? "plan_demo_pro" : "plan_demo_basic",
      price: rupees(pro ? 999 : 499),
      status,
      startedOn,
      cancelledOn,
    });
  }

  interface DemoPayment {
    n: number;
    date: string;
    productId: string;
    revenueAccount: string;
    gross: number;
    fee: number;
    feeTax: number;
    subscriptionId: string | null;
    method: string;
    entryIndex: number;
    settledOn: string | null;
  }
  const paymentPlans: Array<
    Omit<DemoPayment, "n" | "entryIndex" | "settledOn" | "fee" | "feeTax">
  > = [];
  for (const s of subs) {
    for (let k = 0; ; k++) {
      const date = addDays(s.startedOn, 30 * k);
      if (date > asOf) break;
      if (s.cancelledOn && date >= s.cancelledOn) break;
      if (s.status === "paused" && k >= 2 && daysBetween(date, asOf) < 45) break;
      paymentPlans.push({
        date,
        productId: s.product,
        revenueAccount: A.REV_SUBSCRIPTIONS,
        gross: s.price,
        subscriptionId: `sub_demo_${pad(s.n, 4)}`,
        method: pick(["upi", "card", "upi"]),
      });
    }
  }
  months.forEach((key) => {
    const sales = between(2, 6);
    for (let k = 0; k < sales; k++) {
      const date = dateIn(key, between(1, 28));
      if (!date) continue;
      paymentPlans.push({
        date,
        productId: P.course,
        revenueAccount: A.REV_COURSES,
        gross: rupees(4999),
        subscriptionId: null,
        method: pick(["upi", "card", "netbanking"]),
      });
    }
  });
  paymentPlans.sort((x, y) => x.date.localeCompare(y.date));

  const payments: DemoPayment[] = [];
  paymentPlans.forEach((plan, idx) => {
    const n = idx + 1;
    const fee = Math.round(plan.gross * 0.02);
    const feeTax = Math.round(fee * 0.18);
    const draft = razorpayPayment({
      date: plan.date,
      paymentId: `pay_demo_${pad(n, 5)}`,
      gross: plan.gross,
      fee,
      feeTax,
      gstRegistered: false,
      revenueAccount: plan.revenueAccount,
      productId: plan.productId,
      counterpartyId: CP.gateway,
    });
    drafts.push({ draft, createdBy: null });
    payments.push({ ...plan, n, fee, feeTax, entryIndex: drafts.length - 1, settledOn: null });
  });

  // Weekly settlements: pay out everything captured at least 2 days earlier.
  if (payments.length > 0) {
    let settlementNo = 0;
    let pending: DemoPayment[] = [];
    let cursor = 0;
    for (let day = addDays(payments[0]!.date, 3); day <= asOf; day = addDays(day, 7)) {
      while (cursor < payments.length && payments[cursor]!.date <= day)
        pending.push(payments[cursor++]!);
      const due = pending.filter((p) => p.date <= addDays(day, -2));
      if (due.length === 0) continue;
      pending = pending.filter((p) => !due.includes(p));
      const amount = due.reduce((acc, p) => acc + (p.gross - p.fee - p.feeTax), 0);
      settlementNo += 1;
      drafts.push({
        draft: razorpaySettlement({
          date: day,
          settlementId: `setl_demo_${pad(settlementNo, 4)}`,
          amount,
          counterpartyId: CP.gateway,
        }),
        createdBy: null,
      });
      for (const p of due) p.settledOn = day;
    }
  }

  // Stable ids in date order (entries on one date keep their generation order).
  const ordered = drafts
    .map((d, index) => ({ ...d, index }))
    .sort((x, y) => x.draft.date.localeCompare(y.draft.date) || x.index - y.index);
  const entryIdByIndex = new Map<number, string>();
  const entries: DemoEntry[] = ordered.map((d, i) => {
    const id = `demo_je_${pad(i + 1, 4)}`;
    entryIdByIndex.set(d.index, id);
    assertBalanced(d.draft);
    return { id, draft: d.draft, createdBy: d.createdBy };
  });

  out.push("", `-- Journal: ${entries.length} entries, balanced by construction`);
  let lineNo = 0;
  for (const e of entries) {
    emit("journal_entries", {
      id: e.id,
      date: e.draft.date,
      memo: e.draft.memo,
      source: e.draft.source,
      external_ref: e.draft.externalRef ?? null,
      counterparty_id: e.draft.counterpartyId ?? null,
      created_by: e.createdBy,
    });
    emitMany(
      "journal_lines",
      e.draft.lines.map((l) => ({
        id: `demo_jl_${pad(++lineNo, 6)}`,
        entry_id: e.id,
        date: e.draft.date,
        account_id: `acc_${l.accountCode}`,
        debit_paise: l.debit,
        credit_paise: l.credit,
        member_id: l.memberId ?? null,
        product_id: l.productId ?? null,
        gst_rate_bp: l.gstRateBp ?? null,
        memo: l.memo ?? null,
      })),
      10,
    );
  }

  // Contributions that mirror the capital and personal-expense entries.
  out.push("", "-- Contributions");
  const entryOf = (memberId: string, accountCode: string): DemoEntry | undefined =>
    entries.find((e) =>
      e.draft.lines.some((l) => l.memberId === memberId && l.accountCode === accountCode),
    );
  const contribRows: Array<Record<string, string | number | boolean | null>> = [];
  for (const [memberId, code, kind] of [
    [M.a, A.PARTNER_CAPITAL, "capital"],
    [M.b, A.PARTNER_CAPITAL, "capital"],
    [M.a, A.REIMBURSEMENTS_PAYABLE, "expense_paid"],
    [M.b, A.REIMBURSEMENTS_PAYABLE, "expense_paid"],
  ] as const) {
    const e = entryOf(memberId, code);
    if (!e) continue;
    const line = e.draft.lines.find((l) => l.memberId === memberId && l.accountCode === code)!;
    contribRows.push({
      id: `demo_contrib_${contribRows.length + 1}`,
      member_id: memberId,
      kind,
      date: e.draft.date,
      value_paise: line.credit,
      minutes: null,
      note: "Demo contribution",
      journal_entry_id: e.id,
    });
  }
  emitMany("contributions", contribRows);

  // --- Subscriptions and payments tables -------------------------------------------------------
  out.push("", "-- Subscriptions (no customer details are stored)");
  emitMany(
    "subscriptions",
    subs.map((s) => ({
      id: `demo_sub_${pad(s.n, 4)}`,
      razorpay_subscription_id: `sub_demo_${pad(s.n, 4)}`,
      plan_id: s.plan,
      product_id: s.product,
      status: s.status,
      mrr_paise: s.price,
      started_at: `${s.startedOn}T06:30:00.000Z`,
      cancelled_at: s.cancelledOn ? `${s.cancelledOn}T06:30:00.000Z` : null,
      current_end:
        s.status === "cancelled" ? null : `${addDays(asOf, between(1, 29))}T06:30:00.000Z`,
    })),
  );

  out.push("", "-- Razorpay payments (fake ids, no customer details)");
  emitMany(
    "payments",
    payments.map((p) => ({
      id: `demo_pay_${pad(p.n, 5)}`,
      razorpay_payment_id: `pay_demo_${pad(p.n, 5)}`,
      order_id: `order_demo_${pad(p.n, 5)}`,
      razorpay_subscription_id: p.subscriptionId,
      product_id: p.productId,
      amount_paise: p.gross,
      fee_paise: p.fee,
      tax_paise: p.feeTax,
      refunded_paise: 0,
      currency: "INR",
      status: "captured",
      method: p.method,
      captured_at: `${p.date}T06:30:00.000Z`,
      settled_at: p.settledOn ? `${p.settledOn}T11:00:00.000Z` : null,
      journal_entry_id: entryIdByIndex.get(p.entryIndex)!,
    })),
  );

  // --- Projects and tasks -----------------------------------------------------------------------
  out.push("", "-- Projects and tasks");
  const PRJ = {
    content: "demo_project_content",
    compliance: "demo_project_compliance",
    launch: "demo_project_launch",
  };
  emit("projects", {
    id: PRJ.content,
    name: "Demo: Content calendar",
    product_id: P.basic,
    status: "active",
  });
  emit("projects", {
    id: PRJ.compliance,
    name: "Demo: Compliance and finance",
    product_id: null,
    status: "active",
  });
  emit("projects", {
    id: PRJ.launch,
    name: "Demo: Course launch",
    product_id: P.course,
    status: "active",
  });

  const gstDue = nextOccurrenceMonthly20(asOf);
  const isoWeekday = (date: string): number => {
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    return dow === 0 ? 7 : dow;
  };
  const taskRows: Array<Record<string, string | number | boolean | null>> = [];
  const task = (
    title: string,
    projectId: string,
    assigneeId: string,
    status: "todo" | "doing" | "blocked" | "done",
    priority: number,
    impact: string,
    dueOn: string | null,
    extra: { recurrence?: string; completedOn?: string; estimate?: number } = {},
  ): void => {
    taskRows.push({
      id: `demo_task_${pad(taskRows.length + 1, 3)}`,
      project_id: projectId,
      title,
      description: "Demo task (fake)",
      assignee_id: assigneeId,
      status,
      priority,
      impact,
      due_on: dueOn,
      estimate_minutes: extra.estimate ?? null,
      recurrence: extra.recurrence ?? null,
      completed_at: extra.completedOn ? `${extra.completedOn}T09:00:00.000Z` : null,
      created_by: M.a,
    });
  };
  task("File GSTR-3B and pay GST (demo)", PRJ.compliance, M.b, "todo", 2, "compliance", gstDue, {
    recurrence: "monthly:20",
    estimate: 90,
  });
  task("Edit video: Demo Lesson 12", PRJ.content, M.c, "doing", 2, "growth", addDays(asOf, 1), {
    estimate: 240,
  });
  task("Send weekly newsletter", PRJ.content, M.a, "todo", 3, "growth", addDays(asOf, 3), {
    recurrence: `weekly:${isoWeekday(addDays(asOf, 3))}`,
    estimate: 45,
  });
  task(
    "Reconcile Razorpay settlements",
    PRJ.compliance,
    M.b,
    "blocked",
    2,
    "ops",
    addDays(asOf, -2),
    { estimate: 60 },
  );
  task("Plan next course launch", PRJ.launch, M.a, "todo", 1, "revenue", addDays(asOf, 6), {
    estimate: 180,
  });
  task("Review ad spend by product", PRJ.content, M.b, "todo", 3, "cost", addDays(asOf, 14));
  task("Cancel unused software seats", PRJ.compliance, M.a, "todo", 4, "cost", null);
  const doneTasks: Array<[string, string, string, string, number]> = [
    ["Publish launch announcement", PRJ.launch, M.a, "revenue", 4],
    ["Set up Razorpay webhooks", PRJ.compliance, M.b, "ops", 12],
    ["Record course module 3", PRJ.launch, M.a, "growth", 20],
    ["Prepare CA documents", PRJ.compliance, M.b, "compliance", 27],
    ["Edit weekly video", PRJ.content, M.c, "growth", 9],
    ["Negotiate hosting plan", PRJ.compliance, M.b, "cost", 33],
    ["Reply to sponsor email", PRJ.content, M.a, "revenue", 15],
  ];
  for (const [title, project, assignee, impact, daysAgo] of doneTasks) {
    const completedOn = addDays(asOf, -daysAgo);
    task(title, project, assignee, "done", 3, impact, completedOn, { completedOn });
  }
  emitMany("tasks", taskRows);

  // --- Work logs --------------------------------------------------------------------------------
  out.push("", "-- Work logs");
  const logRows: Array<Record<string, string | number | boolean | null>> = [];
  for (let date = firstDay; date <= asOf; date = addDays(date, 1)) {
    if (isoWeekday(date) > 5) continue;
    for (const [memberId, chance, lo, hi] of [
      [M.a, 0.8, 120, 420],
      [M.b, 0.7, 90, 360],
      [M.c, 0.4, 180, 480],
    ] as const) {
      if (rand() > chance) continue;
      logRows.push({
        id: `demo_wl_${pad(logRows.length + 1, 5)}`,
        member_id: memberId,
        task_id: null,
        date,
        minutes: roundTo(between(lo, hi), 15),
        note: pick([
          "Scripting",
          "Recording",
          "Editing",
          "Admin and finance",
          "Community replies",
          "Planning",
        ]),
        deliverable_url: null,
      });
    }
  }
  emitMany("work_logs", logRows, 25);

  // --- Content and metrics ----------------------------------------------------------------------
  out.push("", "-- Content (10 items) and daily metrics");
  interface DemoContent {
    id: string;
    kind: "free" | "premium";
    platform: "youtube" | "premium_site";
    title: string;
    productId: string | null;
    youtubeId: string | null;
    url: string | null;
    creator: string;
    editor: string;
    status: "published" | "editing";
    publishedOn: string | null;
    baseViews: number;
    clickRate: number;
  }
  const contentItems: DemoContent[] = [];
  const freeOffsets = [205, 170, 140, 112, 86, 58, 33];
  freeOffsets.forEach((daysAgo, i) => {
    const publishedOn = addDays(asOf, -daysAgo);
    contentItems.push({
      id: `demo_content_${pad(i + 1, 2)}`,
      kind: "free",
      platform: "youtube",
      title: `Demo Video ${pad(i + 1, 2)}: English tip`,
      productId: null,
      youtubeId: `demoVid${pad(i + 1, 4)}`,
      url: `https://youtube.example.com/watch?v=demoVid${pad(i + 1, 4)}`,
      creator: i % 2 === 0 ? M.a : M.b,
      editor: M.c,
      status: "published",
      publishedOn: publishedOn < firstDay ? firstDay : publishedOn,
      baseViews: between(900, 4200),
      // One popular video with a weak call to action.
      clickRate: i === 2 ? 0.003 : 0.008 + rand() * 0.02,
    });
  });
  contentItems.push({
    id: "demo_content_08",
    kind: "free",
    platform: "youtube",
    title: "Demo Video 08: English tip (in editing)",
    productId: null,
    youtubeId: null,
    url: null,
    creator: M.a,
    editor: M.c,
    status: "editing",
    publishedOn: null,
    baseViews: 0,
    clickRate: 0,
  });
  contentItems.push({
    id: "demo_content_09",
    kind: "premium",
    platform: "premium_site",
    title: "Demo Premium Lesson: Interview Skills",
    productId: P.pro,
    youtubeId: null,
    url: "https://premium.example.com/lessons/interview-skills",
    creator: M.b,
    editor: M.c,
    status: "published",
    publishedOn: addDays(asOf, -75),
    baseViews: 150,
    clickRate: 0,
  });
  contentItems.push({
    id: "demo_content_10",
    kind: "premium",
    platform: "premium_site",
    title: "Demo Premium Lesson: Pronunciation Drills",
    productId: P.course,
    youtubeId: null,
    url: "https://premium.example.com/lessons/pronunciation",
    creator: M.a,
    editor: M.c,
    status: "published",
    publishedOn: addDays(asOf, -40),
    baseViews: 120,
    clickRate: 0,
  });
  emitMany(
    "content",
    contentItems.map((c) => ({
      id: c.id,
      kind: c.kind,
      platform: c.platform,
      title: c.title,
      product_id: c.productId,
      youtube_id: c.youtubeId,
      url: c.url,
      creator_id: c.creator,
      editor_id: c.editor,
      status: c.status,
      published_at: c.publishedOn,
    })),
  );
  const metricRows: Array<Record<string, string | number | boolean | null>> = [];
  const metricsStart = addDays(asOf, -89);
  for (const c of contentItems) {
    if (!c.publishedOn) continue;
    const from = c.publishedOn > metricsStart ? c.publishedOn : metricsStart;
    for (let date = from; date <= asOf; date = addDays(date, 1)) {
      const age = daysBetween(c.publishedOn, date);
      const views = Math.round(
        (c.baseViews / 12) * (0.3 + 0.7 * Math.exp(-age / 35)) * (0.7 + rand() * 0.6),
      );
      metricRows.push({
        content_id: c.id,
        date,
        views,
        watch_minutes: Math.round(views * (2.2 + rand() * 2.3)),
        subs_gained: Math.round(views * 0.002 * rand() * 2),
        site_clicks: Math.round(views * c.clickRate * (0.6 + rand() * 0.8)),
      });
    }
  }
  emitMany("content_metrics_daily", metricRows, 25);

  // --- Ideas ------------------------------------------------------------------------------------
  out.push("", "-- Ideas");
  emitMany("ideas", [
    {
      id: "demo_idea_1",
      title: "Add a yearly plan with two months free",
      description: "Demo idea (fake)",
      source: "human",
      proposer_id: M.a,
      category: "revenue",
      impact: 8,
      confidence: 6,
      ease: 7,
      expected_value_paise: rupees(120000),
      status: "backlog",
    },
    {
      id: "demo_idea_2",
      title: "Pin a signup link on every free video",
      description: "Demo idea (fake)",
      source: "ai",
      proposer_id: null,
      category: "marketing",
      impact: 6,
      confidence: 7,
      ease: 9,
      expected_value_paise: rupees(40000),
      status: "testing",
    },
    {
      id: "demo_idea_3",
      title: "Cut unused software seats",
      description: "Demo idea (fake)",
      source: "human",
      proposer_id: M.b,
      category: "cost",
      impact: 4,
      confidence: 9,
      ease: 9,
      expected_value_paise: rupees(18000),
      status: "won",
    },
    {
      id: "demo_idea_4",
      title: "Run a paid weekend bootcamp",
      description: "Demo idea (fake)",
      source: "human",
      proposer_id: M.a,
      category: "product",
      impact: 7,
      confidence: 4,
      ease: 3,
      expected_value_paise: null,
      status: "suggested",
    },
  ]);

  return { asOf, sql: out.join("\n") + "\n", entries };
}

/** First 20th of a month strictly after `asOf` minus one day, i.e. the next GSTR-3B due date. */
function nextOccurrenceMonthly20(asOf: string): string {
  const key = monthKey(asOf);
  const thisMonth = makeDate(parseMonthKey(key).year, parseMonthKey(key).month, 20);
  if (thisMonth >= asOf) return thisMonth;
  const next = parseMonthKey(addMonths(key, 1));
  return makeDate(next.year, next.month, 20);
}

/** SQL for the fake demo dataset (also includes the India chart of accounts, idempotently). */
export function demoSeedSql(asOf: string = todayIST()): string {
  return buildDemoSeed(asOf).sql;
}
