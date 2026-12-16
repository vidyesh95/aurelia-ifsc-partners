/**
 * Receipt storage logic that takes a `BlobStore` as an argument, so it has no Cloudflare imports
 * and can be unit-tested. `lib/receipts.ts` binds it to the real Worker env.
 *
 * Production stores receipts in a private Backblaze B2 bucket (S3 API); local development uses
 * the simulated R2 binding. Neither is guaranteed: `receiptStore` returns null when B2 is not
 * configured yet and no dev R2 binding exists, and the callers then reject uploads with a 503.
 */
import {
  BlobStoreError,
  selectBlobStore,
  type B2Env,
  type BlobStore,
  type R2Like,
} from "@aurelia/db/blob";
import { newId } from "@aurelia/db";
import { ServiceError } from "./errors";
import { receiptKeyFor, receiptKeyFromParts, validateReceipt } from "./receipt-keys";

export const RECEIPTS_DISABLED_MESSAGE =
  "Receipt storage is not enabled yet. Record the entry without a receipt, or set up Backblaze B2 first.";
export const RECEIPTS_UNAVAILABLE_MESSAGE =
  "Receipt storage is temporarily unavailable. Try again, or record the entry without a receipt.";

/**
 * The receipt store: B2 when fully configured (production), else the dev R2 simulator when bound,
 * else null (storage off). Read through this helper: generated binding types drop `RECEIPTS`
 * (it is only bound in development) and the B2 text/secret bindings are optional at the type level.
 */
export function receiptStore(env: object): BlobStore | null {
  const r2 = (env as { RECEIPTS?: R2Like }).RECEIPTS;
  return selectBlobStore(env as B2Env, r2);
}

/** Store a validated receipt; returns its key. Rejects (503) when storage is not enabled. */
export async function storeReceiptIn(
  store: BlobStore | null,
  file: File,
  date: string,
): Promise<string> {
  if (!store) throw new ServiceError(503, RECEIPTS_DISABLED_MESSAGE);
  // Type comes from the file's own bytes; the browser-supplied MIME type is ignored.
  const detected = await validateReceipt(file);
  const key = receiptKeyFor(date, newId(), file.name, detected.ext);
  try {
    await store.put(key, await file.arrayBuffer(), { contentType: detected.mime });
  } catch (error) {
    if (error instanceof BlobStoreError) {
      console.error("[receipts] upload failed:", error.message);
      throw new ServiceError(503, RECEIPTS_UNAVAILABLE_MESSAGE);
    }
    throw error;
  }
  return key;
}

export async function deleteReceiptFrom(store: BlobStore | null, key: string): Promise<void> {
  if (!store) return;
  try {
    await store.delete(key);
  } catch (error) {
    console.error("[receipts] cleanup failed", error);
  }
}

/** Build the download response for `/finance/receipts/<key>`. Call only after authenticating. */
export async function serveReceipt(store: BlobStore | null, parts: string[]): Promise<Response> {
  if (!store) {
    return Response.json({ error: RECEIPTS_DISABLED_MESSAGE }, { status: 503 });
  }
  // A malformed %-escape makes decodeURIComponent throw; that is a 404, not a 500.
  const key = receiptKeyFromParts(parts);
  if (key === null) return new Response("Not found", { status: 404 });
  let object;
  try {
    object = await store.get(key);
  } catch (error) {
    if (!(error instanceof BlobStoreError)) throw error;
    console.error("[receipts] download failed:", error.message);
    return Response.json({ error: RECEIPTS_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
  if (!object) return new Response("Not found", { status: 404 });
  const type = object.contentType ?? "application/octet-stream";
  return new Response(object.body, {
    headers: {
      "content-type": type,
      "content-disposition": `inline; filename="${key.split("/").pop()}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    },
  });
}
