import { describe, expect, it } from "vite-plus/test";
import {
  AuthError,
  authErrorResponse,
  decideAuthPath,
  devBypassAllowed,
  effectiveRole,
  hasRole,
  hostnameOf,
  isDevelopment,
  isLoopbackHost,
  isRole,
  normalizeEmail,
  parseServiceTokens,
  resolveIdentity,
  roleRank,
  ROLES,
  syntheticDevOwner,
  validTeamDomain,
} from "./auth-core";

describe("roles", () => {
  it("orders viewer < member < partner < owner", () => {
    expect([...ROLES]).toEqual(["viewer", "member", "partner", "owner"]);
    expect(roleRank("viewer")).toBeLessThan(roleRank("member"));
    expect(roleRank("member")).toBeLessThan(roleRank("partner"));
    expect(roleRank("partner")).toBeLessThan(roleRank("owner"));
  });

  it("hasRole is inclusive and monotonic", () => {
    expect(hasRole("owner", "viewer")).toBe(true);
    expect(hasRole("partner", "partner")).toBe(true);
    expect(hasRole("member", "partner")).toBe(false);
    expect(hasRole("viewer", "owner")).toBe(false);
  });

  it("isRole rejects unknown values", () => {
    expect(isRole("owner")).toBe(true);
    expect(isRole("admin")).toBe(false);
    expect(isRole(undefined)).toBe(false);
    expect(isRole("OWNER")).toBe(false);
  });
});

describe("normalizeEmail", () => {
  it("trims and lower-cases", () => {
    expect(normalizeEmail("  Founder@Example.COM ")).toBe("founder@example.com");
  });
  it("rejects non-emails", () => {
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail("no-at-sign")).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
    expect(normalizeEmail(undefined)).toBeNull();
  });
});

describe("parseServiceTokens", () => {
  it("maps client_id to a normalized email", () => {
    const map = parseServiceTokens('{"abc.access":"CLI@Example.com"}');
    expect(map.get("abc.access")).toBe("cli@example.com");
  });
  it("fails closed on missing, malformed or wrongly-shaped input", () => {
    expect(parseServiceTokens(undefined).size).toBe(0);
    expect(parseServiceTokens("").size).toBe(0);
    expect(parseServiceTokens("{not json").size).toBe(0);
    expect(parseServiceTokens("[]").size).toBe(0);
    expect(parseServiceTokens("null").size).toBe(0);
    expect(parseServiceTokens('"str"').size).toBe(0);
  });
  it("drops invalid entries but keeps valid ones", () => {
    const map = parseServiceTokens('{"a":"a@x.com","b":42,"c":"nope","":"e@x.com"}');
    expect([...map.keys()]).toEqual(["a"]);
  });
});

describe("resolveIdentity", () => {
  const tokens = parseServiceTokens('{"client-1.access":"cli@example.com"}');

  it("uses the email claim for human logins", () => {
    expect(resolveIdentity({ email: "Founder@Example.com" }, tokens)).toEqual({
      email: "founder@example.com",
      via: "user",
    });
  });
  it("maps common_name for service tokens", () => {
    expect(resolveIdentity({ common_name: "client-1.access" }, tokens)).toEqual({
      email: "cli@example.com",
      via: "service-token",
    });
  });
  it("denies unmapped service tokens and empty claims", () => {
    expect(resolveIdentity({ common_name: "other.access" }, tokens)).toBeNull();
    expect(resolveIdentity({}, tokens)).toBeNull();
    expect(resolveIdentity({ common_name: "" }, tokens)).toBeNull();
  });
  it("an email claim wins over common_name", () => {
    expect(
      resolveIdentity({ email: "a@x.com", common_name: "client-1.access" }, tokens)?.email,
    ).toBe("a@x.com");
  });
  it("ignores a malformed email claim instead of trusting it", () => {
    expect(resolveIdentity({ email: "garbage" }, tokens)).toBeNull();
  });
});

const LOCAL = { isDevBuild: true, host: "localhost:3000" } as const;

describe("decideAuthPath (dev bypass decision)", () => {
  it("bypasses only in development, in a dev build, on a loopback host, without a token", () => {
    expect(
      decideAuthPath({
        environment: "development",
        hasToken: false,
        devUserEmail: "Founder@Example.com",
        ...LOCAL,
      }),
    ).toEqual({ kind: "dev-bypass", email: "founder@example.com" });
  });

  it("denies a missing token in every other environment", () => {
    for (const environment of ["production", "staging", "test", "Development", "", undefined]) {
      expect(
        decideAuthPath({ environment, hasToken: false, devUserEmail: "a@x.com", ...LOCAL }),
      ).toEqual({ kind: "deny" });
    }
  });

  it("denies when ENVIRONMENT says development but this is not a Vite dev build", () => {
    expect(
      decideAuthPath({
        environment: "development",
        hasToken: false,
        devUserEmail: "a@x.com",
        isDevBuild: false,
        host: "localhost:3000",
      }),
    ).toEqual({ kind: "deny" });
  });

  it("denies when the request host is not loopback, even in a dev build", () => {
    for (const host of [
      "ops.example.com",
      "localhost.evil.com",
      "evil.com:3000",
      "127.0.0.2",
      "0.0.0.0",
      "[::2]:3000",
      "",
      null,
      undefined,
    ]) {
      expect(
        decideAuthPath({
          environment: "development",
          hasToken: false,
          devUserEmail: "a@x.com",
          isDevBuild: true,
          host,
        }),
      ).toEqual({ kind: "deny" });
    }
  });

  it("allows localhost, 127.0.0.1 and [::1], with or without a port", () => {
    for (const host of ["localhost", "LOCALHOST:5173", "127.0.0.1:3000", "[::1]", "[::1]:3000"]) {
      expect(
        decideAuthPath({
          environment: "development",
          hasToken: false,
          devUserEmail: undefined,
          isDevBuild: true,
          host,
        }),
      ).toEqual({ kind: "dev-bypass", email: null });
    }
  });

  it("always verifies a present token, even in development", () => {
    for (const environment of ["development", "production", undefined]) {
      expect(
        decideAuthPath({ environment, hasToken: true, devUserEmail: "a@x.com", ...LOCAL }),
      ).toEqual({ kind: "verify-jwt" });
    }
  });

  it("does not treat a missing DEV_USER_EMAIL as a reason to deny in development", () => {
    expect(
      decideAuthPath({
        environment: "development",
        hasToken: false,
        devUserEmail: undefined,
        ...LOCAL,
      }),
    ).toEqual({ kind: "dev-bypass", email: null });
  });

  it("isDevelopment is an exact match", () => {
    expect(isDevelopment("development")).toBe(true);
    expect(isDevelopment("dev")).toBe(false);
    expect(isDevelopment(undefined)).toBe(false);
  });
});

describe("host helpers", () => {
  it("hostnameOf strips ports and brackets", () => {
    expect(hostnameOf("Example.com:8080")).toBe("example.com");
    expect(hostnameOf("[::1]:3000")).toBe("::1");
    expect(hostnameOf("[::1")).toBeNull();
    expect(hostnameOf(":3000")).toBeNull();
    expect(hostnameOf(null)).toBeNull();
  });
  it("isLoopbackHost and devBypassAllowed fail closed", () => {
    expect(isLoopbackHost("localhost:1")).toBe(true);
    expect(isLoopbackHost("localhost.attacker.io")).toBe(false);
    expect(
      devBypassAllowed({ environment: "development", isDevBuild: true, host: "127.0.0.1:3000" }),
    ).toBe(true);
    expect(
      devBypassAllowed({ environment: "production", isDevBuild: true, host: "localhost" }),
    ).toBe(false);
    expect(
      devBypassAllowed({ environment: "development", isDevBuild: false, host: "localhost" }),
    ).toBe(false);
  });
});

describe("effectiveRole (service tokens)", () => {
  it("caps a service-token identity at partner even when the member is an owner", () => {
    expect(effectiveRole("owner", "service-token")).toBe("partner");
  });
  it("leaves lower roles alone for service tokens", () => {
    expect(effectiveRole("partner", "service-token")).toBe("partner");
    expect(effectiveRole("member", "service-token")).toBe("member");
    expect(effectiveRole("viewer", "service-token")).toBe("viewer");
  });
  it("never caps a human login", () => {
    expect(effectiveRole("owner", "user")).toBe("owner");
  });
});

describe("syntheticDevOwner", () => {
  it("is an owner flagged as dev bypass", () => {
    const viewer = syntheticDevOwner("founder@example.com");
    expect(viewer.role).toBe("owner");
    expect(viewer.isDevBypass).toBe(true);
    expect(viewer.via).toBe("dev-bypass");
    expect(viewer.email).toBe("founder@example.com");
  });
  it("falls back to a localhost address", () => {
    expect(syntheticDevOwner(null).email).toBe("dev@localhost");
  });
});

describe("validTeamDomain", () => {
  it("accepts a normal team domain", () => {
    expect(validTeamDomain("Aurelia.cloudflareaccess.com")).toBe("aurelia.cloudflareaccess.com");
  });
  it("rejects the TODO placeholder, empties and URL tricks", () => {
    expect(validTeamDomain("TODO-your-team.cloudflareaccess.com")).toBeNull();
    expect(validTeamDomain(undefined)).toBeNull();
    expect(validTeamDomain("")).toBeNull();
    expect(validTeamDomain("evil.com/path")).toBeNull();
    expect(validTeamDomain("evil.com@good.com")).toBeNull();
    expect(validTeamDomain("localhost")).toBeNull();
  });
});

describe("authErrorResponse", () => {
  it("maps statuses and never caches", async () => {
    const unauthorized = authErrorResponse(new AuthError(401, "x"));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("cache-control")).toBe("private, no-store");
    expect(await unauthorized.json()).toEqual({ error: "unauthorized" });
    expect(authErrorResponse(new AuthError(403, "x")).status).toBe(403);
  });
});
