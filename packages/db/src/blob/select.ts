import { b2Store, type B2Options } from "./b2.ts";
import { r2Store, type R2Like } from "./r2.ts";
import type { BlobStore } from "./types.ts";

/** The Worker env keys that configure B2 (see cloudflare.config.ts, production mode). */
export interface B2Env {
  B2_S3_ENDPOINT?: string;
  B2_REGION?: string;
  B2_BUCKET?: string;
  B2_PREFIX?: string;
  B2_KEY_ID?: string;
  B2_APPLICATION_KEY?: string;
}

/** Blank, `none` (the secret placeholder, see docs) or a `TODO...` placeholder mean "not set". */
export function isUnset(value: string | undefined | null): boolean {
  const v = (value ?? "").trim();
  return v === "" || v.toLowerCase() === "none" || /^todo/i.test(v);
}

export interface ResolvedB2 {
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  applicationKey: string;
  prefix: string;
}

/** Full B2 settings, or null unless every one of them is really configured. */
export function b2ConfigFrom(env: B2Env): ResolvedB2 | null {
  const { B2_S3_ENDPOINT, B2_REGION, B2_BUCKET, B2_KEY_ID, B2_APPLICATION_KEY } = env;
  if (
    isUnset(B2_S3_ENDPOINT) ||
    isUnset(B2_REGION) ||
    isUnset(B2_BUCKET) ||
    isUnset(B2_KEY_ID) ||
    isUnset(B2_APPLICATION_KEY)
  ) {
    return null;
  }
  const endpoint = B2_S3_ENDPOINT!.trim();
  if (!/^https:\/\/[^/\s]+\/?$/.test(endpoint)) return null; // https only, host only
  const bucket = B2_BUCKET!.trim();
  if (bucket.includes("/")) return null;
  const rawPrefix = isUnset(env.B2_PREFIX) ? "" : env.B2_PREFIX!.trim().replace(/^\/+/, "");
  return {
    endpoint: endpoint.replace(/\/+$/, ""),
    region: B2_REGION!.trim(),
    bucket,
    keyId: B2_KEY_ID!.trim(),
    applicationKey: B2_APPLICATION_KEY!.trim(),
    prefix: rawPrefix === "" || rawPrefix.endsWith("/") ? rawPrefix : `${rawPrefix}/`,
  };
}

/**
 * Pick the storage backend:
 *   1. B2 fully configured (production)      -> b2Store
 *   2. an R2 binding present (dev simulator) -> r2Store
 *   3. otherwise null, meaning storage is off (503 / hidden field / backup skipped).
 * Pass the R2 binding as read from env (`env.RECEIPTS` / `env.BACKUPS`, possibly undefined).
 */
export function selectBlobStore(
  env: B2Env,
  r2?: R2Like | null,
  options?: B2Options,
): BlobStore | null {
  const b2 = b2ConfigFrom(env);
  if (b2) return b2Store(b2, options);
  if (r2) return r2Store(r2);
  return null;
}
