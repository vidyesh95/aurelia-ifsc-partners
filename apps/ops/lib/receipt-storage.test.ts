import { describe, expect, it, vi } from "vite-plus/test";
import { ServiceError, toErrorResult } from "./errors";
import {
  RECEIPTS_DISABLED_MESSAGE,
  deleteReceiptFrom,
  receiptsBucket,
  serveReceipt,
  storeReceiptIn,
} from "./receipt-storage";

const PDF = new File([new TextEncoder().encode("%PDF-1.7\nhello")], "bill.pdf");

class FakeBucket {
  readonly objects = new Map<string, { body: Uint8Array; contentType?: string }>();
  async put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
    this.objects.set(key, {
      body: new Uint8Array(value),
      contentType: opts?.httpMetadata?.contentType,
    });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o ? { body: o.body, httpMetadata: { contentType: o.contentType } } : null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}
const asBucket = (b: FakeBucket): R2Bucket => b as unknown as R2Bucket;

describe("receiptsBucket", () => {
  it("returns the binding when present and null when absent", () => {
    const b = new FakeBucket();
    expect(receiptsBucket({ RECEIPTS: b })).toBe(b);
    expect(receiptsBucket({})).toBeNull();
  });
});

describe("storeReceiptIn", () => {
  it("stores the receipt when the bucket is present", async () => {
    const b = new FakeBucket();
    const key = await storeReceiptIn(asBucket(b), PDF, "2026-12-16");
    expect(key).toMatch(/^receipts\/2026\/12\/.+-bill\.pdf$/);
    expect(b.objects.get(key)?.contentType).toBe("application/pdf");
  });

  it("rejects with a 503 and a clear message when the bucket is absent", async () => {
    const err = await storeReceiptIn(null, PDF, "2026-12-16").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(toErrorResult(err)).toEqual({ status: 503, error: RECEIPTS_DISABLED_MESSAGE });
    expect(RECEIPTS_DISABLED_MESSAGE).toMatch(/Receipt storage is not enabled yet/);
  });
});

describe("deleteReceiptFrom", () => {
  it("deletes when present and is a no-op when absent", async () => {
    const b = new FakeBucket();
    const key = await storeReceiptIn(asBucket(b), PDF, "2026-12-16");
    await deleteReceiptFrom(asBucket(b), key);
    expect(b.objects.size).toBe(0);
    await expect(deleteReceiptFrom(null, key)).resolves.toBeUndefined();
  });

  it("swallows and logs bucket errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = { delete: async () => Promise.reject(new Error("boom")) } as unknown as R2Bucket;
    await expect(deleteReceiptFrom(bad, "k")).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("serveReceipt", () => {
  it("streams the object with hardened headers when the bucket is present", async () => {
    const b = new FakeBucket();
    const key = await storeReceiptIn(asBucket(b), PDF, "2026-12-16");
    const res = await serveReceipt(asBucket(b), key.split("/").slice(1));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("404s for unknown and malformed keys when the bucket is present", async () => {
    const b = asBucket(new FakeBucket());
    expect((await serveReceipt(b, ["2026", "12", "nope.pdf"])).status).toBe(404);
    expect((await serveReceipt(b, ["%E0%A4%A"])).status).toBe(404);
  });

  it("answers 503 JSON when the bucket is absent", async () => {
    const res = await serveReceipt(null, ["2026", "12", "x.pdf"]);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: RECEIPTS_DISABLED_MESSAGE });
  });
});
