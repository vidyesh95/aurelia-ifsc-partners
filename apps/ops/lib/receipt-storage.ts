/**
 * Receipt storage logic that takes the R2 bucket as an argument, so it has no Cloudflare
 * imports and can be unit-tested. `lib/receipts.ts` binds it to the real Worker env.
 *
 * The bucket is optional: R2 is bound only when `R2_ENABLED` is true in cloudflare.config.ts
 * (development always binds it). Generated binding types drop `RECEIPTS` when it is absent, so
 * it is read through `receiptsBucket` instead of `env.RECEIPTS`.
 */
import { newId } from "@aurelia/db";
import { ServiceError } from "./errors";
import { receiptKeyFor, receiptKeyFromParts, validateReceipt } from "./receipt-keys";

export const RECEIPTS_DISABLED_MESSAGE =
  "Receipt storage is not enabled yet. Record the entry without a receipt, or enable R2 first.";

/** The receipts bucket, or null when R2 is not bound (see `R2_ENABLED`). */
export function receiptsBucket(env: object): R2Bucket | null {
  return (env as { RECEIPTS?: R2Bucket }).RECEIPTS ?? null;
}

/** Store a validated receipt; returns its key. Rejects (503) when storage is not enabled. */
export async function storeReceiptIn(
  bucket: R2Bucket | null,
  file: File,
  date: string,
): Promise<string> {
  if (!bucket) throw new ServiceError(503, RECEIPTS_DISABLED_MESSAGE);
  // Type comes from the file's own bytes; the browser-supplied MIME type is ignored.
  const detected = await validateReceipt(file);
  const key = receiptKeyFor(date, newId(), file.name, detected.ext);
  await bucket.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: detected.mime },
  });
  return key;
}

export async function deleteReceiptFrom(bucket: R2Bucket | null, key: string): Promise<void> {
  if (!bucket) return;
  try {
    await bucket.delete(key);
  } catch (error) {
    console.error("[receipts] cleanup failed", error);
  }
}

/** Build the download response for `/finance/receipts/<key>`. Call only after authenticating. */
export async function serveReceipt(bucket: R2Bucket | null, parts: string[]): Promise<Response> {
  if (!bucket) {
    return Response.json({ error: RECEIPTS_DISABLED_MESSAGE }, { status: 503 });
  }
  // A malformed %-escape makes decodeURIComponent throw; that is a 404, not a 500.
  const key = receiptKeyFromParts(parts);
  if (key === null) return new Response("Not found", { status: 404 });
  const object = await bucket.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  const type = object.httpMetadata?.contentType ?? "application/octet-stream";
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
