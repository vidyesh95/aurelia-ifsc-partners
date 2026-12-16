/**
 * Receipt storage in a private Backblaze B2 bucket (simulated R2 in dev). Objects are only ever read through the
 * partner-guarded route `/finance/receipts/[...key]`; the bucket has no public access.
 * The store may be absent (B2 not configured yet); see `lib/receipt-storage.ts`.
 */
import { env } from "cloudflare:workers";
import { deleteReceiptFrom, receiptStore, storeReceiptIn } from "./receipt-storage";

export { isValidReceiptKey, validateReceipt } from "./receipt-keys";

/** True when a receipt store (B2, or the dev R2 binding) is configured. */
export function receiptsEnabled(): boolean {
  return receiptStore(env) !== null;
}

/** Store a validated receipt; returns its key. Throws a 503 ServiceError when storage is off. */
export function storeReceipt(file: File, date: string): Promise<string> {
  return storeReceiptIn(receiptStore(env), file, date);
}

export function deleteReceipt(key: string): Promise<void> {
  return deleteReceiptFrom(receiptStore(env), key);
}
