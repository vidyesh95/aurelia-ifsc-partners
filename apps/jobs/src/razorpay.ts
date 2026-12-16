/**
 * Razorpay webhook handler.
 *
 * Security: the raw request bytes are verified against `X-Razorpay-Signature`
 * (hex HMAC-SHA256 with the webhook secret) in constant time BEFORE anything is parsed.
 * Unauthenticated failures return an empty body; we never echo details.
 *
 * Privacy: only ids, amounts, dates and the notes we need are read from the payload. No
 * customer contact/email/name/card data is stored or logged, and payload bodies are never logged.
 *
 * CPU: free-plan Workers get 10 ms CPU per request, so this does one signature check (native
 * crypto), one JSON.parse, a schema check of the single entity in play, and a handful of D1
 * calls. D1 wait time does not count toward CPU.
 *
 * Idempotency: Razorpay retries (and may deliver out of order). Every handler is safe to repeat:
 * `postEntry` dedupes on `externalRef`, payments and subscriptions upsert by Razorpay id, and
 * unchanged state is not rewritten.
 */
import {
  ACCOUNT_CODES,
  LedgerError,
  fromInclusive,
  razorpayPayment,
  razorpayRefund,
  razorpaySettlement,
  supplyType,
  todayIST,
  type SupplyType,
} from "@aurelia/core";
import {
  getSettings,
  postEntry,
  upsertPayment,
  upsertSubscription,
  type Db,
  type Settings,
} from "@aurelia/db";
import { z } from "zod";
import { describeError, empty, json } from "./http.ts";

export const MAX_BODY_BYTES = 1_048_576; // 1 MiB
/** GST on course/membership sales. */
export const SALE_GST_RATE_BP = 1800;
/** Income accounts a webhook may book to. `notes` can be customer-editable, so keep this tight. */
const REVENUE_ACCOUNTS: ReadonlySet<string> = new Set([
  ACCOUNT_CODES.REV_SUBSCRIPTIONS,
  ACCOUNT_CODES.REV_COURSES,
  ACCOUNT_CODES.REV_LIVE_CLASSES,
]);
const SYSTEM = { actorId: null } as const;

export interface WebhookDeps {
  db: Db;
  /** `RAZORPAY_WEBHOOK_SECRET`. Missing = misconfigured: fail closed with 500. */
  secret: string | undefined;
  /** Optional pre-loaded settings (tests, or a caller that already has them). */
  settings?: Settings;
}

// ---------------------------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------------------------

const HEX_SHA256 = /^[0-9a-fA-F]{64}$/;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Constant-time equality for two byte arrays of the SAME length (no early exit). */
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/**
 * True when `signature` (hex) equals HMAC-SHA256(`body`, `secret`). The MAC is always computed
 * and compared as two 32-byte arrays, so timing does not depend on where they differ.
 */
export async function verifySignature(
  body: Uint8Array,
  signature: string | null,
  secret: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  const wellFormed = signature !== null && HEX_SHA256.test(signature.trim());
  // Compare against a zero array when malformed so the same work happens either way.
  const provided = wellFormed ? hexToBytes(signature.trim()) : new Uint8Array(expected.length);
  return timingSafeEqualBytes(expected, provided) && wellFormed;
}

/** Read the body as bytes, giving up as soon as it exceeds `max`. Returns null when too big. */
async function readBodyCapped(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Payload schemas (only the fields we use; everything else, including PII, is ignored)
// ---------------------------------------------------------------------------------------------

const rzpId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_]+$/);
const paise = z.number().int().nonnegative();
const unixSeconds = z.number().int().positive();
/** Razorpay sends `notes: []` when empty and `{...}` otherwise. */
const notesSchema = z
  .union([z.record(z.string(), z.unknown()), z.array(z.unknown())])
  .nullish()
  .transform((v): Record<string, unknown> => (v && !Array.isArray(v) ? v : {}));

const paymentEntitySchema = z.object({
  id: rzpId,
  amount: paise,
  currency: z.string().length(3),
  fee: paise.nullish(),
  tax: paise.nullish(),
  method: z.string().max(40).nullish(),
  order_id: rzpId.nullish(),
  subscription_id: rzpId.nullish(),
  notes: notesSchema,
  created_at: unixSeconds,
});

const refundEntitySchema = z.object({
  id: rzpId,
  payment_id: rzpId,
  amount: paise,
  currency: z.string().length(3).nullish(),
  created_at: unixSeconds,
});

const settlementEntitySchema = z.object({
  id: rzpId,
  amount: paise,
  utr: z
    .string()
    .max(40)
    .regex(/^[A-Za-z0-9]+$/)
    .nullish(),
  created_at: unixSeconds,
});

const subscriptionEntitySchema = z.object({
  id: rzpId,
  plan_id: rzpId.nullish(),
  status: z.string().max(30).nullish(),
  start_at: unixSeconds.nullish(),
  current_start: unixSeconds.nullish(),
  current_end: unixSeconds.nullish(),
  ended_at: unixSeconds.nullish(),
  quantity: z.number().int().positive().max(10_000).nullish(),
  notes: notesSchema,
});

const planEntitySchema = z.object({
  period: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().positive().max(1000),
  item: z.object({ amount: paise }),
});

function entityOf(payload: Record<string, unknown>, key: string): unknown {
  const wrapper = payload[key];
  return wrapper && typeof wrapper === "object" ? (wrapper as { entity?: unknown }).entity : null;
}

// ---------------------------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------------------------

interface Outcome {
  status: number;
  body: Record<string, unknown>;
}
const ok = (extra: Record<string, unknown> = {}): Outcome => ({
  status: 200,
  body: { ok: true, ...extra },
});
const ignored = (reason?: string): Outcome => ({
  status: 200,
  body: { ok: true, ignored: true, ...(reason ? { reason } : {}) },
});
const badPayload = (event: string): Outcome => {
  console.warn(`razorpay webhook: malformed ${event} payload`);
  return { status: 400, body: { ok: false } };
};

const SUBSCRIPTION_STATUS_BY_EVENT = {
  "subscription.activated": "active",
  "subscription.charged": "active",
  "subscription.pending": "pending",
  "subscription.halted": "paused",
  "subscription.cancelled": "cancelled",
  "subscription.paused": "paused",
  "subscription.resumed": "active",
  "subscription.completed": "cancelled",
} as const;
type SubscriptionEvent = keyof typeof SUBSCRIPTION_STATUS_BY_EVENT;

function isSubscriptionEvent(event: string): event is SubscriptionEvent {
  return Object.hasOwn(SUBSCRIPTION_STATUS_BY_EVENT, event);
}

export async function handleRazorpayWebhook(
  request: Request,
  deps: WebhookDeps,
): Promise<Response> {
  if (request.method !== "POST") return empty(405, { allow: "POST" });
  if (!deps.secret) {
    console.error("razorpay webhook: RAZORPAY_WEBHOOK_SECRET is not configured");
    return empty(500);
  }

  const bytes = await readBodyCapped(request, MAX_BODY_BYTES);
  if (bytes === null) return empty(413);

  const signature = request.headers.get("x-razorpay-signature");
  if (!(await verifySignature(bytes, signature, deps.secret))) return empty(401);

  // From here on the sender is authenticated, so JSON/shape errors are 400s.
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ ok: false }, 400);
  }
  // Hand-rolled envelope check (cheaper than a schema; CPU is tight on the free plan).
  if (!parsed || typeof parsed !== "object") return json({ ok: false }, 400);
  const { event, payload: rawPayload } = parsed as { event?: unknown; payload?: unknown };
  if (typeof event !== "string" || event.length === 0 || event.length > 100) {
    return json({ ok: false }, 400);
  }
  const payload = (rawPayload && typeof rawPayload === "object" ? rawPayload : {}) as Record<
    string,
    unknown
  >;

  try {
    const outcome = await dispatch(event, payload, deps);
    return json(outcome.body, outcome.status);
  } catch (err) {
    console.error(`razorpay webhook: ${event} failed: ${describeError(err)}`);
    // Deterministic bad data will not heal on retry; anything else might.
    const permanent = err instanceof LedgerError || err instanceof RangeError;
    return json({ ok: false }, permanent ? 422 : 500);
  }
}

async function dispatch(
  event: string,
  payload: Record<string, unknown>,
  deps: WebhookDeps,
): Promise<Outcome> {
  switch (event) {
    case "payment.captured":
      return onPaymentCaptured(payload, deps);
    case "refund.processed":
      return onRefundProcessed(payload, deps);
    case "settlement.processed":
      return onSettlementProcessed(payload, deps);
    default:
      if (isSubscriptionEvent(event)) return onSubscriptionEvent(event, payload, deps);
      return { status: 200, body: { ignored: true } };
  }
}

const settingsOf = (deps: WebhookDeps): Promise<Settings> =>
  deps.settings ? Promise.resolve(deps.settings) : getSettings(deps.db);

const iso = (unix: number): string => new Date(unix * 1000).toISOString();
const istDate = (unix: number): string => todayIST(new Date(unix * 1000));

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function supplyFor(settings: Settings, stateCode: string | undefined): SupplyType {
  if (!stateCode || !settings.homeStateCode) return "intra";
  try {
    return supplyType(settings.homeStateCode, stateCode);
  } catch {
    console.warn("razorpay webhook: unknown notes.state_code, defaulting to intra-state supply");
    return "intra";
  }
}

/**
 * Lookups use plain prepared SQL on the underlying D1 client: it is the cheapest option in CPU
 * (no query building) and keeps this package free of a second drizzle-orm instance.
 */
async function first<T>(db: Db, sql: string, ...params: unknown[]): Promise<T | null> {
  return db.$client
    .prepare(sql)
    .bind(...params)
    .first<T>();
}

async function knownProductId(db: Db, candidate: string | undefined): Promise<string | undefined> {
  if (!candidate) return undefined;
  const row = await first<{ id: string }>(db, "select id from products where id = ?", candidate);
  return row?.id;
}

interface PaymentRow {
  status: string;
  amount_paise: number;
  refunded_paise: number;
  journal_entry_id: string | null;
  product_id: string | null;
}

const findPayment = (db: Db, razorpayPaymentId: string): Promise<PaymentRow | null> =>
  first<PaymentRow>(
    db,
    `select status, amount_paise, refunded_paise, journal_entry_id, product_id
     from payments where razorpay_payment_id = ?`,
    razorpayPaymentId,
  );

// payment.captured ----------------------------------------------------------------------------

async function onPaymentCaptured(
  payload: Record<string, unknown>,
  deps: WebhookDeps,
): Promise<Outcome> {
  const parsed = paymentEntitySchema.safeParse(entityOf(payload, "payment"));
  if (!parsed.success) return badPayload("payment.captured");
  const p = parsed.data;
  const { db } = deps;

  if (p.currency.toUpperCase() !== "INR") {
    console.warn(`razorpay webhook: ignoring non-INR payment (${p.currency.toUpperCase()})`);
    return ignored("non_inr");
  }
  if (p.amount === 0) return ignored("zero_amount");

  const settings = await settingsOf(deps);
  const revenueAccount = REVENUE_ACCOUNTS.has(str(p.notes.revenue_account) ?? "")
    ? str(p.notes.revenue_account)!
    : ACCOUNT_CODES.REV_SUBSCRIPTIONS;
  const productId = await knownProductId(db, str(p.notes.product_id));

  // Razorpay's `fee` INCLUDES the GST on it (`tax`); the ledger wants them separate.
  const fee = p.fee ?? 0;
  const feeTax = Math.min(p.tax ?? 0, fee);

  const draft = razorpayPayment({
    date: istDate(p.created_at),
    paymentId: p.id,
    gross: p.amount,
    fee: fee - feeTax,
    feeTax,
    gstRegistered: settings.gstRegistered,
    gstRateBp: SALE_GST_RATE_BP,
    supply: supplyFor(settings, str(p.notes.state_code)),
    revenueAccount,
    ...(productId ? { productId } : {}),
    externalRef: `razorpay:payment:${p.id}`,
  });

  const existing = await findPayment(db, p.id);
  const entry = await postEntry(db, draft, SYSTEM);

  if (existing && existing.journal_entry_id === entry.id) {
    return ok({ duplicate: true });
  }
  await upsertPayment(
    db,
    {
      razorpayPaymentId: p.id,
      // A refund may have been processed first (out-of-order delivery): never downgrade.
      status: existing?.status === "refunded" ? "refunded" : "captured",
      amountPaise: p.amount,
      currency: "INR",
      feePaise: fee,
      taxPaise: feeTax,
      capturedAt: iso(p.created_at),
      journalEntryId: entry.id,
      ...(p.method ? { method: p.method } : {}),
      ...(p.order_id ? { orderId: p.order_id } : {}),
      ...(p.subscription_id ? { razorpaySubscriptionId: p.subscription_id } : {}),
      ...(productId ? { productId } : {}),
    },
    SYSTEM,
  );
  return ok(entry.created ? {} : { duplicate: true });
}

// refund.processed ----------------------------------------------------------------------------

interface OriginalSale {
  revenueAccount: string;
  productId: string | undefined;
  supply: SupplyType;
  rateBp: number;
  hasGst: boolean;
}

/** Reconstruct how the sale was booked from its journal lines, so the refund mirrors it. */
async function loadOriginalSale(db: Db, entryId: string): Promise<OriginalSale | null> {
  const { results } = await db.$client
    .prepare(
      `select a.code, a.type, a.gst_role as role, jl.product_id, jl.gst_rate_bp as rate_bp
       from journal_lines jl join accounts a on a.id = jl.account_id
       where jl.entry_id = ?`,
    )
    .bind(entryId)
    .all<{
      code: string;
      type: string;
      role: string | null;
      product_id: string | null;
      rate_bp: number | null;
    }>();
  const revenue = results.find((r) => r.type === "income");
  if (!revenue) return null;
  const output = results.filter((r) => r.role?.startsWith("output_"));
  return {
    revenueAccount: revenue.code,
    productId: revenue.product_id ?? undefined,
    supply: output.some((r) => r.role === "output_igst") ? "inter" : "intra",
    rateBp: revenue.rate_bp ?? SALE_GST_RATE_BP,
    hasGst: output.length > 0,
  };
}

/** Sum of refund entries booked for a payment. Recomputed, so a retry can never double count. */
async function refundedTotal(db: Db, paymentId: string): Promise<number> {
  const row = await first<{ total: number }>(
    db,
    `select coalesce(sum(jl.credit_paise), 0) as total
     from journal_lines jl
     join journal_entries je on je.id = jl.entry_id
     join accounts a on a.id = jl.account_id
     where a.code = ? and je.external_ref like 'razorpay:refund:%'
       and instr(je.memo, ?) > 0`,
    ACCOUNT_CODES.RAZORPAY_CLEARING,
    ` (payment ${paymentId})`,
  );
  return Number(row?.total ?? 0);
}

async function onRefundProcessed(
  payload: Record<string, unknown>,
  deps: WebhookDeps,
): Promise<Outcome> {
  const parsed = refundEntitySchema.safeParse(entityOf(payload, "refund"));
  if (!parsed.success) return badPayload("refund.processed");
  const r = parsed.data;
  const { db } = deps;

  if (r.currency && r.currency.toUpperCase() !== "INR") {
    console.warn(`razorpay webhook: ignoring non-INR refund (${r.currency.toUpperCase()})`);
    return ignored("non_inr");
  }
  if (r.amount === 0) return ignored("zero_amount");

  const payment = await findPayment(db, r.payment_id);
  const sale = payment?.journal_entry_id
    ? await loadOriginalSale(db, payment.journal_entry_id)
    : null;
  const settings = await settingsOf(deps);
  if (!sale) {
    console.warn("razorpay webhook: refund for a payment we have not booked; using defaults");
  }

  const productId = sale?.productId ?? payment?.product_id ?? undefined;
  const draft = razorpayRefund({
    date: istDate(r.created_at),
    refundId: r.id,
    amount: r.amount,
    gstRegistered: sale ? sale.hasGst : settings.gstRegistered,
    gstRateBp: sale?.rateBp ?? SALE_GST_RATE_BP,
    supply: sale?.supply ?? "intra",
    revenueAccount: sale?.revenueAccount ?? ACCOUNT_CODES.REV_SUBSCRIPTIONS,
    ...(productId ? { productId } : {}),
    memo: `Razorpay refund ${r.id} (payment ${r.payment_id})`,
    externalRef: `razorpay:refund:${r.id}`,
  });
  const entry = await postEntry(db, draft, SYSTEM);

  if (payment) {
    const total = Math.min(await refundedTotal(db, r.payment_id), payment.amount_paise);
    if (total !== payment.refunded_paise) {
      await upsertPayment(
        db,
        {
          razorpayPaymentId: r.payment_id,
          status:
            total >= payment.amount_paise
              ? "refunded"
              : payment.status === "refunded"
                ? "captured"
                : payment.status,
          amountPaise: payment.amount_paise,
          refundedPaise: total,
        },
        SYSTEM,
      );
    }
  }
  return ok(entry.created ? {} : { duplicate: true });
}

// settlement.processed ------------------------------------------------------------------------

async function onSettlementProcessed(
  payload: Record<string, unknown>,
  deps: WebhookDeps,
): Promise<Outcome> {
  const parsed = settlementEntitySchema.safeParse(entityOf(payload, "settlement"));
  if (!parsed.success) return badPayload("settlement.processed");
  const s = parsed.data;
  if (s.amount === 0) return ignored("zero_amount");
  const entry = await postEntry(
    deps.db,
    razorpaySettlement({
      date: istDate(s.created_at),
      settlementId: s.id,
      amount: s.amount,
      ...(s.utr ? { memo: `Razorpay settlement ${s.id} (UTR ${s.utr})` } : {}),
      externalRef: `razorpay:settlement:${s.id}`,
    }),
    SYSTEM,
  );
  return ok(entry.created ? {} : { duplicate: true });
}

// subscription.* ------------------------------------------------------------------------------

/**
 * Monthly recurring amount (ex-GST) from the plan in the payload, or undefined when the payload
 * does not carry one. Plan prices are treated as GST-inclusive, like payments.
 */
function mrrFromPlan(plan: unknown, quantity: number, settings: Settings): number | undefined {
  const parsed = planEntitySchema.safeParse(plan);
  if (!parsed.success) return undefined;
  const { period, interval, item } = parsed.data;
  const perCycle = item.amount * quantity;
  const monthly =
    period === "monthly"
      ? perCycle / interval
      : period === "yearly"
        ? perCycle / (12 * interval)
        : period === "weekly"
          ? (perCycle * 52) / (12 * interval)
          : (perCycle * 30) / interval;
  const rounded = Math.round(monthly);
  return settings.gstRegistered ? fromInclusive(rounded, SALE_GST_RATE_BP).taxable : rounded;
}

async function onSubscriptionEvent(
  event: SubscriptionEvent,
  payload: Record<string, unknown>,
  deps: WebhookDeps,
): Promise<Outcome> {
  const parsed = subscriptionEntitySchema.safeParse(entityOf(payload, "subscription"));
  if (!parsed.success) return badPayload(event);
  const s = parsed.data;
  const { db } = deps;
  const status = SUBSCRIPTION_STATUS_BY_EVENT[event];

  const existing = await first<{
    status: string;
    mrr_paise: number;
    current_end: string | null;
    started_at: string | null;
    cancelled_at: string | null;
  }>(
    db,
    `select status, mrr_paise, current_end, started_at, cancelled_at
     from subscriptions where razorpay_subscription_id = ?`,
    s.id,
  );
  // Cancelled is terminal in Razorpay; a late "charged"/"activated" must not resurrect it.
  if (existing?.status === "cancelled" && status !== "cancelled") {
    return ignored("already_cancelled");
  }

  const settings = await settingsOf(deps);
  const mrr = mrrFromPlan(entityOf(payload, "plan"), s.quantity ?? 1, settings);
  const productId = await knownProductId(db, str(s.notes.product_id));
  const currentEnd = s.current_end ? iso(s.current_end) : undefined;
  const ended = status === "cancelled";

  if (
    existing &&
    existing.status === status &&
    (mrr === undefined || existing.mrr_paise === mrr) &&
    (currentEnd === undefined || existing.current_end === currentEnd)
  ) {
    return ok({ duplicate: true });
  }

  const startUnix = s.start_at ?? s.current_start;
  await upsertSubscription(
    db,
    {
      razorpaySubscriptionId: s.id,
      status,
      ...(s.plan_id ? { planId: s.plan_id } : {}),
      ...(productId ? { productId } : {}),
      ...(mrr !== undefined ? { mrrPaise: mrr } : {}),
      ...(startUnix && status === "active" && !existing?.started_at
        ? { startedAt: iso(startUnix) }
        : {}),
      ...(ended ? { cancelledAt: existing?.cancelled_at ?? iso(s.ended_at ?? nowUnix()) } : {}),
      ...(currentEnd ? { currentEnd } : {}),
    },
    SYSTEM,
  );
  return ok();
}

function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}
