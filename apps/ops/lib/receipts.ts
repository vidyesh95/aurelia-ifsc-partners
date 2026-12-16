/**
 * Receipt storage in the private R2 bucket. Objects are only ever read through the
 * partner-guarded route `/finance/receipts/[...key]`; the bucket has no public access.
 * The bucket may be absent (R2 not enabled yet); see `lib/receipt-storage.ts`.
 */
import { env } from "cloudflare:workers";
import { deleteReceiptFrom, receiptsBucket, storeReceiptIn } from "./receipt-storage";

export { isValidReceiptKey, validateReceipt } from "./receipt-keys";

/** True when the RECEIPTS R2 binding exists in this deployment. */
export function receiptsEnabled(): boolean {
  return receiptsBucket(env) !== null;
}

/** Store a validated receipt; returns its key. Throws a 503 ServiceError when R2 is off. */
export function storeReceipt(file: File, date: string): Promise<string> {
  return storeReceiptIn(receiptsBucket(env), file, date);
}

export function deleteReceipt(key: string): Promise<void> {
  return deleteReceiptFrom(receiptsBucket(env), key);
}
