import { describe, expect, it } from "vite-plus/test";
import { ApiClient, buildRequest, redactHeaders, REDACTED, scrubSecret } from "./client.ts";
import { resolveConfig } from "./config.ts";
import { ConfigError } from "./errors.ts";
import { makeHarness } from "./testing.ts";

const SECRET = "s3cr3t-value-xyz";
const TOKEN_ENV = { CF_ACCESS_CLIENT_ID: "id.access", CF_ACCESS_CLIENT_SECRET: SECRET };

describe("resolveConfig", () => {
  it("defaults to the local ops dev server", () => {
    expect(resolveConfig({})).toEqual({ baseUrl: "http://localhost:5173" });
  });
  it("prefers the flag over OPS_BASE_URL and trims trailing slashes", () => {
    expect(resolveConfig({ OPS_BASE_URL: "https://a.example/" }).baseUrl).toBe("https://a.example");
    expect(
      resolveConfig({ OPS_BASE_URL: "https://a.example/" }, "http://localhost:9/").baseUrl,
    ).toBe("http://localhost:9");
  });
  it("rejects bad urls and half-configured tokens (exit 2)", () => {
    expect(() => resolveConfig({ OPS_BASE_URL: "not a url" })).toThrow(ConfigError);
    expect(() => resolveConfig({ OPS_BASE_URL: "ftp://x" })).toThrow(ConfigError);
    expect(() => resolveConfig({ CF_ACCESS_CLIENT_ID: "x" })).toThrow(/together/);
    expect(() => resolveConfig({ ...TOKEN_ENV, OPS_BASE_URL: "http://ops.example.com" })).toThrow(
      /plain http/,
    );
  });
  it("allows the token over http for localhost", () => {
    expect(resolveConfig(TOKEN_ENV).clientSecret).toBe(SECRET);
  });
});

describe("buildRequest", () => {
  it("sets Access headers only when both token vars are present", () => {
    const withToken = buildRequest(
      resolveConfig({ ...TOKEN_ENV, OPS_BASE_URL: "https://ops.example" }),
      {
        method: "GET",
        path: "/api/me",
      },
    );
    expect(withToken.init.headers["CF-Access-Client-Id"]).toBe("id.access");
    expect(withToken.init.headers["CF-Access-Client-Secret"]).toBe(SECRET);

    const without = buildRequest(resolveConfig({}), { method: "GET", path: "/api/me" });
    expect(Object.keys(without.init.headers).map((k) => k.toLowerCase())).not.toContain(
      "cf-access-client-id",
    );
  });

  it("builds query strings, skipping undefined, and JSON / text bodies", () => {
    const config = resolveConfig({});
    const get = buildRequest(config, {
      method: "GET",
      path: "/api/tasks",
      query: { status: "open", x: undefined },
    });
    expect(get.url).toBe("http://localhost:5173/api/tasks?status=open");

    const json = buildRequest(config, { method: "POST", path: "/p", json: { a: 1 } });
    expect(json.init.body).toBe('{"a":1}');
    expect(json.init.headers["content-type"]).toBe("application/json");

    const csv = buildRequest(config, {
      method: "POST",
      path: "/p",
      text: "a,b",
      contentType: "text/csv",
    });
    expect(csv.init.body).toBe("a,b");
    expect(csv.init.headers["content-type"]).toBe("text/csv");
  });
});

describe("redaction", () => {
  it("replaces the secret header and scrubs free text", () => {
    expect(redactHeaders({ "CF-Access-Client-Secret": SECRET, a: "b" })).toEqual({
      "CF-Access-Client-Secret": REDACTED,
      a: "b",
    });
    expect(scrubSecret(`oops ${SECRET} twice ${SECRET}`, SECRET)).toBe(
      `oops ${REDACTED} twice ${REDACTED}`,
    );
    expect(scrubSecret("plain", undefined)).toBe("plain");
  });

  it("never logs the secret in verbose mode, but still sends it", async () => {
    const h = makeHarness(() => ({ body: { id: "1" } }));
    const logs: string[] = [];
    const client = new ApiClient({
      config: resolveConfig({ ...TOKEN_ENV, OPS_BASE_URL: "https://ops.example" }),
      fetch: h.deps.fetch,
      verbose: true,
      log: (l) => logs.push(l),
    });
    await client.get("/api/me");
    const log = logs.join("\n");
    expect(log).toContain("> GET https://ops.example/api/me");
    expect(log).toContain("CF-Access-Client-Id: id.access");
    expect(log).toContain(`CF-Access-Client-Secret: ${REDACTED}`);
    expect(log).not.toContain(SECRET);
    expect(h.calls[0]!.headers["CF-Access-Client-Secret"]).toBe(SECRET);
  });

  it("is silent when not verbose", async () => {
    const h = makeHarness(() => ({ body: {} }));
    const logs: string[] = [];
    const client = new ApiClient({
      config: resolveConfig({}),
      fetch: h.deps.fetch,
      log: (l) => logs.push(l),
    });
    await client.get("/api/me");
    expect(logs).toEqual([]);
  });
});

describe("ApiClient errors", () => {
  const run = (status: number, body: unknown, headers?: Record<string, string>) => {
    const h = makeHarness(() => ({ status, body, ...(headers ? { headers } : {}) }));
    const client = new ApiClient({ config: resolveConfig({}), fetch: h.deps.fetch });
    return client.get("/api/x").then(
      () => undefined,
      (e: unknown) => e as import("./errors.ts").CliError,
    );
  };

  it.each([
    [400, 1],
    [404, 1],
    [409, 1],
    [401, 2],
    [403, 2],
  ])("HTTP %i exits %i with the API message", async (status, exitCode) => {
    const err = await run(status, { error: "nope", fieldErrors: { memo: "required" } });
    expect(err?.message).toBe("nope");
    expect(err?.exitCode).toBe(exitCode);
    expect(err?.status).toBe(status);
    expect(err?.fieldErrors).toEqual({ memo: "required" });
    if (exitCode === 2) expect(err?.hint).toMatch(/service token|Access policy/i);
  });

  it("treats a redirect (Access login) as an auth problem", async () => {
    const err = await run(302, null, { location: "https://team.cloudflareaccess.com/login" });
    expect(err?.exitCode).toBe(2);
    expect(err?.message).toContain("cloudflareaccess.com");
  });

  it("flags non-JSON success bodies", async () => {
    const h = makeHarness(() => ({
      raw: "<html></html>",
      headers: { "content-type": "text/html" },
    }));
    const client = new ApiClient({ config: resolveConfig({}), fetch: h.deps.fetch });
    await expect(client.get("/api/x")).rejects.toMatchObject({ exitCode: 2 });
  });

  it("maps network failures to a config error", async () => {
    const client = new ApiClient({
      config: resolveConfig({ ...TOKEN_ENV }),
      fetch: (async () => {
        throw new TypeError(`fetch failed ${SECRET}`);
      }) as typeof fetch,
    });
    const err = await client.get("/api/x").catch((e: unknown) => e as ConfigError);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).exitCode).toBe(2);
    expect((err as ConfigError).message).not.toContain(SECRET);
  });
});
