import type { BlobBody, BlobStore } from "./types.ts";

/** The slice of `R2Bucket` the stores use (the node test fakes satisfy it too). */
export interface R2Like {
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{
    body: ReadableStream<Uint8Array>;
    httpMetadata?: { contentType?: string };
  } | null>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
  delete(keys: string | string[]): Promise<void>;
}

/** Development only: wraps the Miniflare-simulated R2 binding. Production never binds R2. */
export function r2Store(bucket: R2Like): BlobStore {
  return {
    async put(key: string, body: BlobBody, options = {}) {
      await bucket.put(
        key,
        body,
        options.contentType ? { httpMetadata: { contentType: options.contentType } } : {},
      );
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return { body: object.body, contentType: object.httpMetadata?.contentType ?? null };
    },
    async delete(keys) {
      await bucket.delete(keys);
    },
    async list(options = {}) {
      const page = await bucket.list(options);
      return {
        keys: page.objects.map((o) => o.key),
        ...(page.truncated && page.cursor ? { cursor: page.cursor } : {}),
      };
    },
  };
}
