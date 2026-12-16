/**
 * Receipt storage in the private R2 bucket. Objects are only ever read through the
 * partner-guarded route `/finance/receipts/[...key]`; the bucket has no public access.
 */
import { env } from "cloudflare:workers";
import { newId } from "@aurelia/db";
import { receiptKeyFor, validateReceipt } from "./receipt-keys";

export { isValidReceiptKey, validateReceipt } from "./receipt-keys";

/** Store a validated receipt; returns its key. */
export async function storeReceipt(file: File, date: string): Promise<string> {
  // Type comes from the file's own bytes; the browser-supplied MIME type is ignored.
  const detected = await validateReceipt(file);
  const key = receiptKeyFor(date, newId(), file.name, detected.ext);
  await env.RECEIPTS.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: detected.mime },
  });
  return key;
}

export async function deleteReceipt(key: string): Promise<void> {
  try {
    await env.RECEIPTS.delete(key);
  } catch (error) {
    console.error("[receipts] cleanup failed", error);
  }
}
