/**
 * Backblaze B2 through its S3-compatible API, signed with AWS SigV4 (`aws4fetch`) over `fetch`.
 * Path-style URLs: `<endpoint>/<bucket>/<prefix><key>`. The bucket stays private; the Worker is
 * the only reader and writer (never hand a signed URL to a browser).
 *
 * Free-plan notes (10 ms CPU, 50 subrequests per invocation):
 *  - every call is exactly one subrequest (aws4fetch's own retry loop is disabled);
 *  - PUT sends `x-amz-content-sha256: UNSIGNED-PAYLOAD` (allowed over HTTPS), so a receipt of up
 *    to 10 MB is never hashed in the Worker. `signPayload` switches to a real SHA-256 if a
 *    provider ever rejects that;
 *  - GET bodies are streamed straight through.
 *
 * Errors are `BlobStoreError`s that name the operation, status and S3 error code only.
 */
import { AwsClient } from "aws4fetch";
import {
  BlobStoreError,
  type BlobBody,
  type BlobListOptions,
  type BlobListPage,
  type BlobObject,
  type BlobStore,
} from "./types.ts";

export interface B2Config {
  /** S3 endpoint from the bucket page, e.g. `https://s3.us-west-004.backblazeb2.com`. */
  endpoint: string;
  /** Region segment of the endpoint, e.g. `us-west-004`. */
  region: string;
  bucket: string;
  keyId: string;
  applicationKey: string;
  /** Optional namespace added in front of every key (empty or ending in `/`). */
  prefix?: string;
}

export interface B2Options {
  /** Test seam. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Hash PUT bodies with SHA-256 instead of sending UNSIGNED-PAYLOAD. Costs CPU on big files. */
  signPayload?: boolean;
}

const encoder = new TextEncoder();
const MAX_DELETE_BATCH = 1000;

const encodeKey = (key: string): string => key.split("/").map(encodeURIComponent).join("/");

const xmlEscape = (s: string): string =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const xmlUnescape = (s: string): string =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

const xmlTag = (xml: string, tag: string): string | null => {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? xmlUnescape(m[1]!) : null;
};

const toBytes = (body: BlobBody): Uint8Array =>
  typeof body === "string"
    ? encoder.encode(body)
    : body instanceof Uint8Array
      ? body
      : new Uint8Array(body);

const hex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function errorFrom(operation: string, res: Response): Promise<BlobStoreError> {
  let code: string | null = null;
  try {
    // Error bodies are tiny XML documents; only the <Code> element is kept.
    code = xmlTag((await res.text()).slice(0, 4096), "Code");
  } catch {
    // Unreadable body: the status alone is still useful.
  }
  return new BlobStoreError(operation, res.status, code && /^\w+$/.test(code) ? code : null);
}

export function b2Store(config: B2Config, options: B2Options = {}): BlobStore {
  const endpoint = config.endpoint.replace(/\/+$/, "");
  const prefix = config.prefix ?? "";
  const doFetch = options.fetch ?? ((input: Request) => fetch(input));
  // One client per store: it caches the derived signing key for the day.
  const client = new AwsClient({
    accessKeyId: config.keyId,
    secretAccessKey: config.applicationKey,
    service: "s3",
    region: config.region,
    retries: 0,
  });
  const bucketUrl = `${endpoint}/${encodeURIComponent(config.bucket)}`;
  const objectUrl = (key: string): string => `${bucketUrl}/${encodeKey(prefix + key)}`;

  /** Sign and send one request. Network and signing failures become a credential-free error. */
  async function send(
    operation: string,
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: Uint8Array },
  ): Promise<Response> {
    try {
      const signed = await client.sign(url, {
        method: init.method,
        headers: init.headers ?? {},
        ...(init.body ? { body: init.body as unknown as BodyInit } : {}),
      });
      return await doFetch(signed);
    } catch (error) {
      // Deliberately drop the original message: it could echo the request URL.
      console.error(`[blob] ${operation} request failed: ${(error as Error)?.name ?? "Error"}`);
      throw new BlobStoreError(operation, null, null);
    }
  }

  async function payloadHash(bytes: Uint8Array): Promise<string> {
    if (!options.signPayload) return "UNSIGNED-PAYLOAD";
    return hex(await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer));
  }

  /** Content-MD5 for DeleteObjects (S3 requires it; B2 accepts it). Absent where MD5 is missing. */
  async function contentMd5(bytes: Uint8Array): Promise<Record<string, string>> {
    try {
      const digest = await crypto.subtle.digest("MD5", bytes as unknown as ArrayBuffer);
      return { "content-md5": btoa(String.fromCharCode(...new Uint8Array(digest))) };
    } catch {
      return {};
    }
  }

  return {
    async put(key, body, putOptions = {}) {
      const bytes = toBytes(body);
      const res = await send("put", objectUrl(key), {
        method: "PUT",
        headers: {
          "content-type": putOptions.contentType ?? "application/octet-stream",
          "x-amz-content-sha256": await payloadHash(bytes),
        },
        body: bytes,
      });
      if (!res.ok) throw await errorFrom("put", res);
      await res.body?.cancel();
    },

    async get(key): Promise<BlobObject | null> {
      const res = await send("get", objectUrl(key), { method: "GET" });
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) throw await errorFrom("get", res);
      if (!res.body) return { body: new Response("").body!, contentType: null };
      return { body: res.body, contentType: res.headers.get("content-type") };
    },

    async delete(keys) {
      const all = Array.isArray(keys) ? keys : [keys];
      for (let i = 0; i < all.length; i += MAX_DELETE_BATCH) {
        const batch = all.slice(i, i + MAX_DELETE_BATCH);
        if (batch.length === 1) {
          const res = await send("delete", objectUrl(batch[0]!), { method: "DELETE" });
          if (!res.ok && res.status !== 404) throw await errorFrom("delete", res);
          await res.body?.cancel();
          continue;
        }
        const body = encoder.encode(
          `<Delete>${batch
            .map((k) => `<Object><Key>${xmlEscape(prefix + k)}</Key></Object>`)
            .join("")}<Quiet>true</Quiet></Delete>`,
        );
        const res = await send("delete", `${bucketUrl}/?delete`, {
          method: "POST",
          headers: {
            "content-type": "application/xml",
            "x-amz-content-sha256": await payloadHash(body),
            ...(await contentMd5(body)),
          },
          body,
        });
        if (!res.ok) throw await errorFrom("delete", res);
        // S3 reports per-object failures inside a 200 response.
        const text = await res.text();
        if (/<Error>/.test(text)) {
          const code = xmlTag(text, "Code");
          throw new BlobStoreError("delete", res.status, code && /^\w+$/.test(code) ? code : null);
        }
      }
    },

    async list(listOptions: BlobListOptions = {}): Promise<BlobListPage> {
      const query = new URLSearchParams({ "list-type": "2" });
      query.set("prefix", prefix + (listOptions.prefix ?? ""));
      if (listOptions.limit) query.set("max-keys", String(Math.min(listOptions.limit, 1000)));
      if (listOptions.cursor) query.set("continuation-token", listOptions.cursor);
      const res = await send("list", `${bucketUrl}/?${query}`, { method: "GET" });
      if (!res.ok) throw await errorFrom("list", res);
      const xml = await res.text();
      const keys = [
        ...xml.matchAll(/<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g),
      ]
        .map((m) => xmlUnescape(m[1]!))
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
      const token = xmlTag(xml, "NextContinuationToken");
      return {
        keys,
        ...(xmlTag(xml, "IsTruncated") === "true" && token ? { cursor: token } : {}),
      };
    },
  };
}
