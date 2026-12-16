import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { setSetting, type Db } from "@aurelia/db";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MAX_BODY_BYTES, handleRazorpayWebhook, verifySignature } from "./razorpay.ts";
import { routeRequest } from "./router.ts";
import { SECRET, eventBody, sign, webhookRequest } from "./test-helpers.ts";

let db: Db;
let d1: TestD1;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  await setSetting(db, "gstRegistered", true, { actorId: null });
  await setSetting(db, "homeStateCode", "29", { actorId: null });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const deliver = (body: string, signature?: string | null) =>
  handleRazorpayWebhook(webhookRequest(body, { signature }), { db, secret: SECRET });

async function rows<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
  return (
    await d1
      .prepare(sql)
      .bind(...params)
      .all()
  ).results as T[];
}
const count = async (table: string): Promise<number> =>
  Number((await rows<{ c: number }>(`select count(*) as c from ${table}`))[0]!.c);

// created_at 2026-12-14T20:00:00Z = 2026-12-15 01:30 IST
const CREATED_AT = Date.UTC(2026, 11, 14, 20, 0, 0) / 1000;

const paymentPayload = (over: Record<string, unknown> = {}) => ({
  payment: {
    entity: {
      id: "pay_TEST000001",
      amount: 118_000,
      currency: "INR",
      fee: 2360,
      tax: 425,
      method: "upi",
      order_id: "order_TEST0001",
      notes: [],
      created_at: CREATED_AT,
      // PII that must never be stored:
      email: "buyer@example.com",
      contact: "+919999999999",
      ...over,
    },
  },
});
const captured = (over?: Record<string, unknown>) =>
  eventBody("payment.captured", paymentPayload(over));

describe("signature", () => {
  const ping = eventBody("some.unknown_event", {});

  it("accepts a valid signature", async () => {
    const res = await deliver(ping);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ignored: true });
  });

  it("rejects an invalid signature with 401 and an empty body", async () => {
    const res = await deliver(ping, sign(ping, "wrong_secret"));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
  });

  it("rejects a missing signature", async () => {
    expect((await deliver(ping, null)).status).toBe(401);
  });

  it("rejects malformed signatures (wrong length, non-hex)", async () => {
    expect((await deliver(ping, "abc")).status).toBe(401);
    expect((await deliver(ping, "z".repeat(64))).status).toBe(401);
    expect((await deliver(ping, "")).status).toBe(401);
  });

  it("rejects a tampered body", async () => {
    const signature = sign(captured());
    const tampered = captured({ amount: 1_180_000 });
    expect((await deliver(tampered, signature)).status).toBe(401);
    expect(await count("journal_entries")).toBe(0);
  });

  it("verifySignature compares the exact HMAC", async () => {
    const bytes = new TextEncoder().encode("hello");
    expect(await verifySignature(bytes, sign("hello"), SECRET)).toBe(true);
    expect(await verifySignature(bytes, sign("hello").toUpperCase(), SECRET)).toBe(true);
    expect(await verifySignature(bytes, sign("hellO"), SECRET)).toBe(false);
  });

  it("fails closed with 500 when the secret is not configured", async () => {
    const res = await handleRazorpayWebhook(webhookRequest(ping), { db, secret: undefined });
    expect(res.status).toBe(500);
  });

  it("returns 400 for a signed body that is not JSON or has no event", async () => {
    expect((await deliver("not json")).status).toBe(400);
    expect((await deliver(JSON.stringify({ nope: 1 }))).status).toBe(400);
    expect((await deliver("null")).status).toBe(400);
  });
});

describe("router", () => {
  const deps = () => ({ db, secret: SECRET });

  it("404s unknown paths with no body", async () => {
    for (const path of ["/", "/admin", "/webhooks", "/webhooks/razorpay/", "/webhooks/stripe"]) {
      const res = await routeRequest(webhookRequest("{}", { path }), deps);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("");
    }
  });

  it("405s non-POST on the webhook path", async () => {
    for (const method of ["GET", "PUT", "DELETE", "HEAD"]) {
      const res = await routeRequest(webhookRequest("{}", { method }), deps);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("does not touch the database for unrelated requests", async () => {
    const getDeps = vi.fn(deps);
    await routeRequest(webhookRequest("{}", { path: "/x" }), getDeps);
    expect(getDeps).not.toHaveBeenCalled();
  });

  it("413s oversize bodies (streamed, no content-length)", async () => {
    const body = "x".repeat(MAX_BODY_BYTES + 1);
    const res = await routeRequest(webhookRequest(body), deps);
    expect(res.status).toBe(413);
  });

  it("413s when content-length already exceeds the cap", async () => {
    const res = await routeRequest(
      webhookRequest("{}", { headers: { "content-length": String(MAX_BODY_BYTES + 1) } }),
      deps,
    );
    expect(res.status).toBe(413);
  });

  it("accepts a body of exactly the cap size (then fails on content, not size)", async () => {
    const body = "x".repeat(MAX_BODY_BYTES);
    const res = await routeRequest(webhookRequest(body), deps);
    expect(res.status).toBe(400);
  });
});

describe("payment.captured", () => {
  it("posts a balanced entry: Rs 1,180 incl. 18% GST, fee 2360 (incl. 425 GST)", async () => {
    const res = await deliver(captured());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const [entry] = await rows<{ id: string; date: string; source: string; external_ref: string }>(
      "select id, date, source, external_ref from journal_entries",
    );
    expect(entry).toMatchObject({
      date: "2026-12-15", // IST date of created_at, not the UTC date
      source: "razorpay",
      external_ref: "razorpay:payment:pay_TEST000001",
    });
    const lines = await rows<{ code: string; debit_paise: number; credit_paise: number }>(
      `select a.code, jl.debit_paise, jl.credit_paise from journal_lines jl
       join accounts a on a.id = jl.account_id order by a.code`,
    );
    const by = Object.fromEntries(lines.map((l) => [l.code, l.debit_paise - l.credit_paise]));
    expect(by).toEqual({
      "1100": 118_000 - 2360, // clearing: what Razorpay will settle
      "1220": 425, // input IGST on the fee
      "2100": -9000, // output CGST
      "2110": -9000, // output SGST
      "4000": -100_000,
      "5400": 2360 - 425, // fee excluding its GST
    });
    expect(lines.reduce((a, l) => a + l.debit_paise, 0)).toBe(
      lines.reduce((a, l) => a + l.credit_paise, 0),
    );

    const [p] = await rows<Record<string, unknown>>("select * from payments");
    expect(p).toMatchObject({
      razorpay_payment_id: "pay_TEST000001",
      status: "captured",
      amount_paise: 118_000,
      fee_paise: 2360,
      tax_paise: 425,
      refunded_paise: 0,
      currency: "INR",
      method: "upi",
      order_id: "order_TEST0001",
      journal_entry_id: entry!.id,
      captured_at: new Date(CREATED_AT * 1000).toISOString(),
    });
  });

  it("is idempotent: replays do not duplicate and never fail", async () => {
    const body = captured();
    expect((await deliver(body)).status).toBe(200);
    const again = await deliver(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect((await deliver(body)).status).toBe(200);
    expect(await count("journal_entries")).toBe(1);
    expect(await count("payments")).toBe(1);
    expect(await count("journal_lines")).toBe(6);
  });

  it("recovers when the entry exists but the payments row is missing (crash between writes)", async () => {
    const body = captured();
    await deliver(body);
    await d1.exec("delete from payments");
    expect((await deliver(body)).status).toBe(200);
    expect(await count("journal_entries")).toBe(1);
    const [p] = await rows<{ journal_entry_id: string | null }>("select * from payments");
    expect(p!.journal_entry_id).not.toBeNull();
  });

  it("stores no customer PII anywhere", async () => {
    await deliver(captured());
    const dump = JSON.stringify([
      await rows("select * from payments"),
      await rows("select * from journal_entries"),
      await rows("select * from audit_log"),
    ]);
    expect(dump).not.toContain("buyer@example.com");
    expect(dump).not.toContain("9999999999");
    expect(dump).not.toContain("@");
  });

  it("ignores non-INR payments with a 200", async () => {
    const res = await deliver(captured({ currency: "USD" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ignored: true });
    expect(await count("journal_entries")).toBe(0);
    expect(await count("payments")).toBe(0);
  });

  it("uses IGST for an inter-state buyer (notes.state_code)", async () => {
    await deliver(captured({ notes: { state_code: "27" } }));
    const codes = (
      await rows<{ code: string }>(
        `select a.code from journal_lines jl join accounts a on a.id = jl.account_id`,
      )
    ).map((r) => r.code);
    expect(codes).toContain("2120");
    expect(codes).not.toContain("2100");
  });

  it("falls back to intra-state for an unknown state code", async () => {
    expect((await deliver(captured({ notes: { state_code: "99" } }))).status).toBe(200);
    const codes = (
      await rows<{ code: string }>(
        `select a.code from journal_lines jl join accounts a on a.id = jl.account_id`,
      )
    ).map((r) => r.code);
    expect(codes).toContain("2100");
  });

  it("honours notes.revenue_account for income codes it allows, ignores others", async () => {
    await deliver(captured({ id: "pay_TEST000002", notes: { revenue_account: "4010" } }));
    await deliver(captured({ id: "pay_TEST000003", notes: { revenue_account: "5400" } }));
    await deliver(captured({ id: "pay_TEST000004", notes: { revenue_account: "4100" } }));
    const rev = await rows<{ ref: string; code: string }>(
      `select je.external_ref as ref, a.code from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
       join accounts a on a.id = jl.account_id where a.type = 'income' order by je.external_ref`,
    );
    expect(rev.map((r) => r.code)).toEqual(["4010", "4000", "4000"]);
  });

  it("tags the product only when it exists", async () => {
    await d1.exec("insert into products (id, kind, name) values ('prod_x', 'course', 'X')");
    await deliver(captured({ id: "pay_TEST000002", notes: { product_id: "prod_x" } }));
    await deliver(captured({ id: "pay_TEST000003", notes: { product_id: "prod_missing" } }));
    const tagged = await rows<{ ref: string; product_id: string | null }>(
      `select je.external_ref as ref, jl.product_id from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
       join accounts a on a.id = jl.account_id where a.code = '4000' order by je.external_ref`,
    );
    expect(tagged.map((t) => t.product_id)).toEqual(["prod_x", null]);
    expect(
      (
        await rows<{ product_id: string | null }>(
          "select product_id from payments order by razorpay_payment_id",
        )
      ).map((p) => p.product_id),
    ).toEqual(["prod_x", null]);
  });

  it("books no GST lines when the business is not GST registered", async () => {
    await setSetting(db, "gstRegistered", false, { actorId: null });
    await deliver(captured());
    const lines = await rows<{ code: string; debit_paise: number; credit_paise: number }>(
      `select a.code, jl.debit_paise, jl.credit_paise from journal_lines jl
       join accounts a on a.id = jl.account_id order by a.code`,
    );
    expect(lines.map((l) => l.code)).toEqual(["1100", "4000", "5400"]);
    expect(lines.find((l) => l.code === "4000")!.credit_paise).toBe(118_000);
    expect(lines.find((l) => l.code === "5400")!.debit_paise).toBe(2360); // fee + its GST
  });

  it("returns 400 for a malformed payment entity and 422 for impossible amounts", async () => {
    expect((await deliver(eventBody("payment.captured", { payment: {} }))).status).toBe(400);
    expect((await deliver(captured({ fee: 200_000 }))).status).toBe(422);
    expect(await count("journal_entries")).toBe(0);
  });

  it("never downgrades a refunded payment when payment.captured is replayed late", async () => {
    await deliver(captured());
    await deliver(refund("rfnd_TEST000001", 118_000));
    expect((await rows<{ status: string }>("select status from payments"))[0]!.status).toBe(
      "refunded",
    );
    await deliver(captured());
    expect((await rows<{ status: string }>("select status from payments"))[0]!.status).toBe(
      "refunded",
    );
  });
});

const refund = (id: string, amount: number, over: Record<string, unknown> = {}) =>
  eventBody("refund.processed", {
    refund: {
      entity: {
        id,
        payment_id: "pay_TEST000001",
        amount,
        currency: "INR",
        created_at: CREATED_AT + 3600,
        ...over,
      },
    },
  });

describe("refund.processed", () => {
  beforeEach(async () => {
    await deliver(captured());
  });

  it("mirrors the sale (same revenue account and tax split) and tracks refunded_paise", async () => {
    const res = await deliver(refund("rfnd_TEST000001", 59_000));
    expect(res.status).toBe(200);
    const lines = await rows<{ code: string; debit_paise: number; credit_paise: number }>(
      `select a.code, jl.debit_paise, jl.credit_paise from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
       join accounts a on a.id = jl.account_id
       where je.external_ref = 'razorpay:refund:rfnd_TEST000001' order by a.code`,
    );
    expect(lines).toEqual([
      { code: "1100", debit_paise: 0, credit_paise: 59_000 },
      { code: "2100", debit_paise: 4500, credit_paise: 0 },
      { code: "2110", debit_paise: 4500, credit_paise: 0 },
      { code: "4000", debit_paise: 50_000, credit_paise: 0 },
    ]);
    const [p] = await rows<{ status: string; refunded_paise: number }>("select * from payments");
    expect(p).toMatchObject({ status: "captured", refunded_paise: 59_000 });
  });

  it("is idempotent and a second refund completes it", async () => {
    const first = refund("rfnd_TEST000001", 59_000);
    await deliver(first);
    expect((await deliver(first)).status).toBe(200);
    expect(await count("journal_entries")).toBe(2);
    expect(
      (await rows<{ refunded_paise: number }>("select refunded_paise from payments"))[0]!
        .refunded_paise,
    ).toBe(59_000);

    await deliver(refund("rfnd_TEST000002", 59_000));
    const [p] = await rows<{ status: string; refunded_paise: number }>("select * from payments");
    expect(p).toMatchObject({ status: "refunded", refunded_paise: 118_000 });
    expect(await count("journal_entries")).toBe(3);
  });

  it("books a refund for an unknown payment with defaults instead of failing", async () => {
    const res = await deliver(refund("rfnd_TEST000009", 1000, { payment_id: "pay_UNKNOWN0001" }));
    expect(res.status).toBe(200);
    expect(await count("journal_entries")).toBe(2);
  });

  it("ignores non-INR refunds", async () => {
    const res = await deliver(refund("rfnd_TEST000003", 1000, { currency: "USD" }));
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(await count("journal_entries")).toBe(1);
  });
});

describe("settlement.processed", () => {
  const settlement = (id = "setl_TEST000001") =>
    eventBody("settlement.processed", {
      settlement: { entity: { id, amount: 115_640, utr: "UTR123456", created_at: CREATED_AT } },
    });

  it("moves money from Razorpay clearing to the bank, once", async () => {
    expect((await deliver(settlement())).status).toBe(200);
    expect((await deliver(settlement())).status).toBe(200);
    const lines = await rows<{ code: string; debit_paise: number; credit_paise: number }>(
      `select a.code, jl.debit_paise, jl.credit_paise from journal_lines jl
       join accounts a on a.id = jl.account_id order by a.code`,
    );
    expect(lines).toEqual([
      { code: "1000", debit_paise: 115_640, credit_paise: 0 },
      { code: "1100", debit_paise: 0, credit_paise: 115_640 },
    ]);
    const [e] = await rows<{ external_ref: string; memo: string }>("select * from journal_entries");
    expect(e).toMatchObject({ external_ref: "razorpay:settlement:setl_TEST000001" });
    expect(e!.memo).toContain("UTR123456");
  });
});

describe("subscription events", () => {
  const sub = (event: string, entity: Record<string, unknown> = {}, plan?: unknown) =>
    eventBody(event, {
      subscription: { entity: { id: "sub_TEST000001", plan_id: "plan_TEST0001", ...entity } },
      ...(plan ? { plan: { entity: plan } } : {}),
    });
  const status = async (): Promise<string | undefined> =>
    (await rows<{ status: string }>("select status from subscriptions"))[0]?.status;

  it.each([
    ["subscription.activated", "active"],
    ["subscription.charged", "active"],
    ["subscription.pending", "pending"],
    ["subscription.halted", "paused"],
    ["subscription.paused", "paused"],
    ["subscription.resumed", "active"],
    ["subscription.cancelled", "cancelled"],
    ["subscription.completed", "cancelled"],
  ])("%s -> %s", async (event, expected) => {
    expect((await deliver(sub(event))).status).toBe(200);
    expect(await status()).toBe(expected);
    expect(await count("subscriptions")).toBe(1);
  });

  it("computes ex-GST MRR from a monthly plan when registered, and keeps it when absent", async () => {
    const plan = { period: "monthly", interval: 1, item: { amount: 99_900 } };
    await deliver(sub("subscription.activated", { start_at: CREATED_AT }, plan));
    const [row] = await rows<{ mrr_paise: number; started_at: string; plan_id: string }>(
      "select * from subscriptions",
    );
    expect(row).toMatchObject({ mrr_paise: 84_661, plan_id: "plan_TEST0001" });
    expect(row!.started_at).toBe(new Date(CREATED_AT * 1000).toISOString());
    await deliver(sub("subscription.charged")); // no plan in payload
    expect(
      (await rows<{ mrr_paise: number }>("select mrr_paise from subscriptions"))[0]!.mrr_paise,
    ).toBe(84_661);
  });

  it("normalises yearly plans to a month and uses plan price as-is when unregistered", async () => {
    await setSetting(db, "gstRegistered", false, { actorId: null });
    await deliver(
      sub(
        "subscription.activated",
        {},
        { period: "yearly", interval: 1, item: { amount: 120_000 } },
      ),
    );
    expect(
      (await rows<{ mrr_paise: number }>("select mrr_paise from subscriptions"))[0]!.mrr_paise,
    ).toBe(10_000);
  });

  it("is idempotent and does not rewrite unchanged state", async () => {
    await deliver(sub("subscription.activated"));
    const audits = await count("audit_log");
    expect((await deliver(sub("subscription.activated"))).status).toBe(200);
    expect(await count("subscriptions")).toBe(1);
    expect(await count("audit_log")).toBe(audits);
  });

  it("treats cancelled as terminal when a late event arrives out of order", async () => {
    await deliver(sub("subscription.cancelled", { ended_at: CREATED_AT }));
    const res = await deliver(sub("subscription.charged"));
    expect(await res.json()).toMatchObject({ ignored: true });
    expect(await status()).toBe("cancelled");
    expect(
      (await rows<{ cancelled_at: string }>("select cancelled_at from subscriptions"))[0]!
        .cancelled_at,
    ).toBe(new Date(CREATED_AT * 1000).toISOString());
  });
});

describe("other events", () => {
  it("acknowledges unknown events with { ignored: true }", async () => {
    const res = await deliver(eventBody("order.paid", { order: { entity: { id: "order_X" } } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ignored: true });
  });
});
