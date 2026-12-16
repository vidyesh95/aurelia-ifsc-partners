import { describe, expect, it, vi } from "vite-plus/test";
import { b2Store, BlobStoreError, b2ConfigFrom, selectBlobStore, type R2Like } from "./index.ts";

const SECRET = "SUPERSECRET-APP-KEY-0123456789";
const KEY_ID = "004abcdef0123450000000001";
const config = {
  endpoint: "https://s3.us-west-004.backblazeb2.com",
  region: "us-west-004",
  bucket: "aurelia-private",
  keyId: KEY_ID,
  applicationKey: SECRET,
};

type Handler = (req: Request) => Response | Promise<Response>;
function mockStore(handler: Handler, prefix = "") {
  const calls: Request[] = [];
  const fetchMock = vi.fn(async (input: Request) => {
    calls.push(input);
    return handler(input);
  });
  const store = b2Store({ ...config, prefix }, { fetch: fetchMock as unknown as typeof fetch });
  return { store, calls, fetchMock };
}

describe("b2Store put", () => {
  it("PUTs path-style with prefix, UNSIGNED-PAYLOAD and a SigV4 Authorization header", async () => {
    const { store, calls } = mockStore(() => new Response(null, { status: 200 }), "prod/");
    await store.put("receipts/2026/12/a b.pdf", new Uint8Array([1, 2, 3]), {
      contentType: "application/pdf",
    });
    expect(calls).toHaveLength(1);
    const req = calls[0]!;
    expect(req.method).toBe("PUT");
    expect(req.url).toBe(
      "https://s3.us-west-004.backblazeb2.com/aurelia-private/prod/receipts/2026/12/a%20b.pdf",
    );
    expect(req.headers.get("x-amz-content-sha256")).toBe("UNSIGNED-PAYLOAD");
    expect(req.headers.get("content-type")).toBe("application/pdf");
    expect(req.headers.get("x-amz-date")).toMatch(/^\d{8}T\d{6}Z$/);
    const auth = req.headers.get("authorization")!;
    const date = req.headers.get("x-amz-date")!.slice(0, 8);
    expect(auth).toMatch(
      new RegExp(
        `^AWS4-HMAC-SHA256 Credential=${KEY_ID}/${date}/us-west-004/s3/aws4_request, SignedHeaders=[a-z0-9;-]*host[a-z0-9;-]*x-amz-content-sha256[a-z0-9;-]*, Signature=[0-9a-f]{64}$`,
      ),
    );
    expect(new Uint8Array(await req.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("hashes the body with SHA-256 when signPayload is on", async () => {
    const calls: Request[] = [];
    const store = b2Store(config, {
      signPayload: true,
      fetch: (async (r: Request) => {
        calls.push(r);
        return new Response(null, { status: 200 });
      }) as unknown as typeof fetch,
    });
    await store.put("k", "hello");
    expect(calls[0]!.headers.get("x-amz-content-sha256")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  it("makes exactly one request per call (no hidden retries) and never leaks the secret", async () => {
    const { store, fetchMock } = mockStore(
      () =>
        new Response(
          `<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>key ${SECRET} bad</Message></Error>`,
          { status: 403 },
        ),
    );
    const err = await store.put("k", "x").catch((e: unknown) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(BlobStoreError);
    const e = err as BlobStoreError;
    expect(e).toMatchObject({ operation: "put", status: 403, code: "AccessDenied" });
    for (const text of [e.message, String(e.stack), JSON.stringify(e)]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(KEY_ID);
      expect(text).not.toMatch(/AWS4-HMAC|Signature=|Authorization/i);
    }
  });

  it("turns network failures into a credential-free error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store } = mockStore(() => {
      throw new TypeError(`fetch failed for https://x/?X-Amz-Signature=${SECRET}`);
    });
    const err = (await store.put("k", "x").catch((e: unknown) => e)) as BlobStoreError;
    expect(err).toBeInstanceOf(BlobStoreError);
    expect(err.status).toBeNull();
    expect(err.message).not.toContain(SECRET);
    expect(spy.mock.calls.flat().join(" ")).not.toContain(SECRET);
    spy.mockRestore();
  });
});

describe("b2Store get", () => {
  it("streams the body through with its content type", async () => {
    const { store, calls } = mockStore(
      () =>
        new Response("pdf-bytes", { status: 200, headers: { "content-type": "application/pdf" } }),
    );
    const got = await store.get("receipts/x.pdf");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(
      "https://s3.us-west-004.backblazeb2.com/aurelia-private/receipts/x.pdf",
    );
    expect(got?.contentType).toBe("application/pdf");
    expect(await new Response(got!.body).text()).toBe("pdf-bytes");
  });

  it("returns null on 404 and throws on other failures", async () => {
    const missing = mockStore(
      () => new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }),
    );
    expect(await missing.store.get("nope")).toBeNull();
    const broken = mockStore(() => new Response("", { status: 500 }));
    await expect(broken.store.get("k")).rejects.toMatchObject({ status: 500, operation: "get" });
  });
});

describe("b2Store delete and list", () => {
  it("deletes one key with DELETE and treats 404 as success", async () => {
    const { store, calls } = mockStore(() => new Response(null, { status: 404 }), "p/");
    await store.delete("a/b");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url).toBe("https://s3.us-west-004.backblazeb2.com/aurelia-private/p/a/b");
  });

  it("deletes many keys with one DeleteObjects POST and escapes XML", async () => {
    const { store, calls } = mockStore(() => new Response("<DeleteResult></DeleteResult>"), "p/");
    await store.delete(["a&b", "c"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://s3.us-west-004.backblazeb2.com/aurelia-private/?delete");
    expect(await calls[0]!.text()).toContain("<Key>p/a&amp;b</Key>");
  });

  it("fails when DeleteObjects reports per-object errors inside a 200", async () => {
    const { store } = mockStore(
      () =>
        new Response(
          "<DeleteResult><Error><Key>a</Key><Code>AccessDenied</Code></Error></DeleteResult>",
        ),
    );
    await expect(store.delete(["a", "b"])).rejects.toMatchObject({ code: "AccessDenied" });
  });

  it("lists with prefix, strips the store prefix and returns the continuation cursor", async () => {
    const { store, calls } = mockStore(
      () =>
        new Response(
          `<ListBucketResult><Contents><Key>p/backups/2026-01-01/a&amp;b.ndjson</Key></Contents>` +
            `<Contents><Key>p/backups/2026-01-01/c.ndjson</Key></Contents>` +
            `<IsTruncated>true</IsTruncated><NextContinuationToken>tok&amp;1</NextContinuationToken></ListBucketResult>`,
        ),
      "p/",
    );
    const page = await store.list({ prefix: "backups/", limit: 1000, cursor: "c0" });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/aurelia-private/");
    expect(url.searchParams.get("list-type")).toBe("2");
    expect(url.searchParams.get("prefix")).toBe("p/backups/");
    expect(url.searchParams.get("max-keys")).toBe("1000");
    expect(url.searchParams.get("continuation-token")).toBe("c0");
    expect(page).toEqual({
      keys: ["backups/2026-01-01/a&b.ndjson", "backups/2026-01-01/c.ndjson"],
      cursor: "tok&1",
    });
  });

  it("omits the cursor when the listing is complete", async () => {
    const { store } = mockStore(
      () =>
        new Response(
          "<ListBucketResult><Contents><Key>k</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>",
        ),
    );
    expect(await store.list()).toEqual({ keys: ["k"] });
  });
});

describe("b2ConfigFrom / selectBlobStore", () => {
  const full = {
    B2_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
    B2_REGION: "us-west-004",
    B2_BUCKET: "aurelia-private",
    B2_PREFIX: "",
    B2_KEY_ID: KEY_ID,
    B2_APPLICATION_KEY: SECRET,
  };
  const r2 = {
    put: vi.fn(async () => undefined),
    get: vi.fn(async () => null),
    list: vi.fn(async () => ({ objects: [{ key: "dev/k" }], truncated: false })),
    delete: vi.fn(async () => undefined),
  } satisfies R2Like;

  it("is null for placeholders, none, blanks, missing values and bad endpoints", () => {
    expect(b2ConfigFrom(full)).toMatchObject({ bucket: "aurelia-private", prefix: "" });
    for (const patch of [
      { B2_S3_ENDPOINT: "TODO-b2-endpoint" },
      { B2_REGION: "TODO-b2-region" },
      { B2_BUCKET: "TODO-b2-bucket" },
      { B2_KEY_ID: "none" },
      { B2_APPLICATION_KEY: "none" },
      { B2_KEY_ID: "" },
      { B2_APPLICATION_KEY: "   " },
      { B2_APPLICATION_KEY: undefined },
      { B2_S3_ENDPOINT: "http://s3.us-west-004.backblazeb2.com" },
      { B2_S3_ENDPOINT: "https://host/with/path" },
      { B2_BUCKET: "a/b" },
    ]) {
      expect(b2ConfigFrom({ ...full, ...patch }), JSON.stringify(Object.keys(patch))).toBeNull();
    }
  });

  it("normalises the prefix", () => {
    expect(b2ConfigFrom({ ...full, B2_PREFIX: "/prod" })?.prefix).toBe("prod/");
    expect(b2ConfigFrom({ ...full, B2_PREFIX: "none" })?.prefix).toBe("");
  });

  it("chooses B2 when fully configured, even if an R2 binding exists", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const store = selectBlobStore(full, r2, { fetch: fetchMock as unknown as typeof fetch })!;
    await store.put("k", "x");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r2.put).not.toHaveBeenCalled();
  });

  it("falls back to the R2 binding (dev) and to null (storage off)", async () => {
    const dev = selectBlobStore({ ...full, B2_BUCKET: "TODO-b2-bucket" }, r2)!;
    expect(await dev.list()).toEqual({ keys: ["dev/k"] });
    await dev.put("k", "x", { contentType: "text/plain" });
    expect(r2.put).toHaveBeenCalledWith("k", "x", { httpMetadata: { contentType: "text/plain" } });
    expect(selectBlobStore({}, null)).toBeNull();
    expect(selectBlobStore({})).toBeNull();
  });
});
