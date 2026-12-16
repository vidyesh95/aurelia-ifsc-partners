/** Shared helpers for tests only. Never imported by the worker. */
import { createHmac } from "node:crypto";
import type { BackupBucket } from "./backup.ts";

export const SECRET = "test_webhook_secret";

export const sign = (body: string, secret = SECRET): string =>
  createHmac("sha256", secret).update(body).digest("hex");

export function webhookRequest(
  body: string,
  opts: { signature?: string | null; method?: string; path?: string; headers?: HeadersInit } = {},
): Request {
  const headers = new Headers(opts.headers);
  const signature = opts.signature === undefined ? sign(body) : opts.signature;
  if (signature !== null) headers.set("x-razorpay-signature", signature);
  const method = opts.method ?? "POST";
  return new Request(`https://jobs.example.test${opts.path ?? "/webhooks/razorpay"}`, {
    method,
    headers,
    ...(method === "GET" || method === "HEAD" ? {} : { body }),
  });
}

export function eventBody(event: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ entity: "event", event, payload });
}

/** In-memory stand-in for an R2 bucket (put/list/delete). */
export class FakeR2 implements BackupBucket {
  readonly objects = new Map<string, Uint8Array>();
  readonly calls = { put: 0, list: 0, delete: 0 };

  async put(key: string, value: Uint8Array | string): Promise<void> {
    this.calls.put++;
    this.objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value);
  }

  async list(opts: { prefix?: string; cursor?: string; limit?: number } = {}) {
    this.calls.list++;
    const keys = [...this.objects.keys()]
      .filter((k) => k.startsWith(opts.prefix ?? ""))
      .sort()
      .filter((k) => (opts.cursor ? k > opts.cursor : true));
    const limit = opts.limit ?? 1000;
    const page = keys.slice(0, limit);
    const truncated = keys.length > limit;
    return {
      objects: page.map((key) => ({ key })),
      truncated,
      ...(truncated ? { cursor: page.at(-1)! } : {}),
    };
  }

  async delete(keys: string | string[]): Promise<void> {
    this.calls.delete++;
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }

  text(key: string): string {
    const v = this.objects.get(key);
    if (!v) throw new Error(`missing object ${key}`);
    return new TextDecoder().decode(v);
  }
}
