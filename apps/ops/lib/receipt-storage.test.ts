import { describe, expect, it, vi } from "vite-plus/test";
import { BlobStoreError, type BlobBody, type BlobStore } from "@aurelia/db/blob";
import { ServiceError, toErrorResult } from "./errors";
import {
  RECEIPTS_DISABLED_MESSAGE,
  RECEIPTS_UNAVAILABLE_MESSAGE,
  deleteReceiptFrom,
  receiptStore,
  serveReceipt,
  storeReceiptIn,
} from "./receipt-storage";

const PDF = new File([new TextEncoder().encode("%PDF-1.7\nhello")], "bill.pdf");

class FakeStore implements BlobStore {
  readonly objects = new Map<string, { body: Uint8Array; contentType?: string }>();
  async put(key: string, value: BlobBody, opts?: { contentType?: string }) {
    const body =
      typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
    this.objects.set(key, {
      body,
      ...(opts?.contentType ? { contentType: opts.contentType } : {}),
    });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o
      ? {
          body: new Response(o.body as unknown as BodyInit).body!,
          contentType: o.contentType ?? null,
        }
      : null;
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }
  async list() {
    return { keys: [...this.objects.keys()] };
  }
}

describe("receiptStore", () => {
  const b2 = {
    B2_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
    B2_REGION: "us-west-004",
    B2_BUCKET: "aurelia-private",
    B2_KEY_ID: "id",
    B2_APPLICATION_KEY: "key",
  };

  it("is null with placeholder B2 settings and no dev R2 binding", () => {
    expect(receiptStore({})).toBeNull();
    expect(
      receiptStore({ ...b2, B2_S3_ENDPOINT: "TODO-b2-endpoint", B2_KEY_ID: "none" }),
    ).toBeNull();
  });

  it("uses the dev R2 binding when B2 is not configured", async () => {
    const binding = {
      put: vi.fn(async () => undefined),
      get: vi.fn(async () => null),
      list: vi.fn(),
      delete: vi.fn(),
    };
    const store = receiptStore({ RECEIPTS: binding })!;
    await store.put("k", "v", { contentType: "text/plain" });
    expect(binding.put).toHaveBeenCalledWith("k", "v", {
      httpMetadata: { contentType: "text/plain" },
    });
  });

  it("uses B2 when fully configured, even if a dev R2 binding exists", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
    const binding = { put: vi.fn(), get: vi.fn(), list: vi.fn(), delete: vi.fn() };
    await receiptStore({ ...b2, RECEIPTS: binding })!.put("receipts/k", "v");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(binding.put).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("storeReceiptIn", () => {
  it("stores the receipt when the bucket is present", async () => {
    const b = new FakeStore();
    const key = await storeReceiptIn(b, PDF, "2026-12-16");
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

describe("storeReceiptIn failures", () => {
  it("maps a storage failure to a clean 503 that leaks nothing", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      put: async () => Promise.reject(new BlobStoreError("put", 403, "AccessDenied")),
    } as unknown as BlobStore;
    const err = await storeReceiptIn(broken, PDF, "2026-12-16").catch((e: unknown) => e);
    expect(toErrorResult(err)).toEqual({ status: 503, error: RECEIPTS_UNAVAILABLE_MESSAGE });
    spy.mockRestore();
  });
});

describe("deleteReceiptFrom", () => {
  it("deletes when present and is a no-op when absent", async () => {
    const b = new FakeStore();
    const key = await storeReceiptIn(b, PDF, "2026-12-16");
    await deleteReceiptFrom(b, key);
    expect(b.objects.size).toBe(0);
    await expect(deleteReceiptFrom(null, key)).resolves.toBeUndefined();
  });

  it("swallows and logs bucket errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = { delete: async () => Promise.reject(new Error("boom")) } as unknown as BlobStore;
    await expect(deleteReceiptFrom(bad, "k")).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("serveReceipt", () => {
  it("streams the object with hardened headers when the bucket is present", async () => {
    const b = new FakeStore();
    const key = await storeReceiptIn(b, PDF, "2026-12-16");
    const res = await serveReceipt(b, key.split("/").slice(1));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("404s for unknown and malformed keys when the bucket is present", async () => {
    const b = new FakeStore();
    expect((await serveReceipt(b, ["2026", "12", "nope.pdf"])).status).toBe(404);
    expect((await serveReceipt(b, ["%E0%A4%A"])).status).toBe(404);
  });

  it("answers 503 JSON (no details) when the store fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      get: async () => Promise.reject(new BlobStoreError("get", 403, "AccessDenied")),
    } as unknown as BlobStore;
    const res = await serveReceipt(broken, ["2026", "12", "x.pdf"]);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: RECEIPTS_UNAVAILABLE_MESSAGE });
    spy.mockRestore();
  });

  it("sends the hardened headers on B2-style responses without a content type", async () => {
    const b = new FakeStore();
    await b.put("receipts/2026/12/x.bin", "x");
    const res = await serveReceipt(b, ["2026", "12", "x.bin"]);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="x.bin"');
  });

  it("answers 503 JSON when the bucket is absent", async () => {
    const res = await serveReceipt(null, ["2026", "12", "x.pdf"]);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: RECEIPTS_DISABLED_MESSAGE });
  });
});
