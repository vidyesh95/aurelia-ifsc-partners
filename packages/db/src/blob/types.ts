/**
 * The one storage shape both Workers use for receipts (apps/ops) and backups (apps/jobs).
 *
 * Production talks to a private Backblaze B2 bucket (`b2Store`); local development uses the
 * Miniflare R2 simulator (`r2Store`), which needs no account. Neither Worker binds R2 in
 * production, so a missing store (`null` from `selectBlobStore`) means "storage is off".
 *
 * Keys are the caller's logical keys (`receipts/2026/12/...`); an optional store prefix is added
 * and removed transparently.
 */
export type BlobBody = Uint8Array | ArrayBuffer | string;

export interface BlobPutOptions {
  contentType?: string;
}

export interface BlobObject {
  /** Streamed through to the caller, never buffered. */
  body: ReadableStream<Uint8Array>;
  contentType: string | null;
}

export interface BlobListOptions {
  prefix?: string;
  cursor?: string;
  /** At most 1000 (S3 and R2 cap). */
  limit?: number;
}

export interface BlobListPage {
  /** Logical keys (store prefix already removed). */
  keys: string[];
  /** Present when more results remain: pass it back as `cursor`. */
  cursor?: string;
}

export interface BlobStore {
  put(key: string, body: BlobBody, options?: BlobPutOptions): Promise<void>;
  /** `null` when the object does not exist. */
  get(key: string): Promise<BlobObject | null>;
  /** Missing keys are not an error. */
  delete(keys: string | string[]): Promise<void>;
  list(options?: BlobListOptions): Promise<BlobListPage>;
}

/**
 * Raised for any failed storage call. The message carries the operation, HTTP status and the S3
 * error code only: never credentials, the Authorization header, signed URLs or response bodies.
 */
export class BlobStoreError extends Error {
  readonly operation: string;
  readonly status: number | null;
  readonly code: string | null;

  constructor(operation: string, status: number | null, code: string | null) {
    super(
      `Blob storage ${operation} failed` +
        (status === null ? " (network error)" : ` (HTTP ${status}${code ? ` ${code}` : ""})`),
    );
    this.name = "BlobStoreError";
    this.operation = operation;
    this.status = status;
    this.code = code;
  }
}
