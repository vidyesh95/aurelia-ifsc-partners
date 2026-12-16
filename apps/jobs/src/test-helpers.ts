/** Shared helpers for tests only. Never imported by the worker. */
import { createHmac } from "node:crypto";
import type {
  BlobBody,
  BlobListOptions,
  BlobListPage,
  BlobObject,
  BlobPutOptions,
  BlobStore,
} from "@aurelia/db/blob";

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

/** In-memory stand-in for the blob store (put/get/list/delete) with call counters. */
export class FakeBlobStore implements BlobStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly contentTypes = new Map<string, string | undefined>();
  readonly calls = { put: 0, get: 0, list: 0, delete: 0 };

  async put(key: string, value: BlobBody, options?: BlobPutOptions): Promise<void> {
    this.calls.put++;
    const bytes =
      typeof value === "string"
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? value
          : new Uint8Array(value);
    this.objects.set(key, bytes);
    this.contentTypes.set(key, options?.contentType);
  }

  async get(key: string): Promise<BlobObject | null> {
    this.calls.get++;
    const v = this.objects.get(key);
    if (!v) return null;
    return {
      body: new Response(v as unknown as BodyInit).body!,
      contentType: this.contentTypes.get(key) ?? null,
    };
  }

  async list(opts: BlobListOptions = {}): Promise<BlobListPage> {
    this.calls.list++;
    const keys = [...this.objects.keys()]
      .filter((k) => k.startsWith(opts.prefix ?? ""))
      .sort()
      .filter((k) => (opts.cursor ? k > opts.cursor : true));
    const limit = opts.limit ?? 1000;
    const page = keys.slice(0, limit);
    return { keys: page, ...(keys.length > limit ? { cursor: page.at(-1)! } : {}) };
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
