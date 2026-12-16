/**
 * Pure, runtime-agnostic parts of authentication and authorization.
 *
 * Nothing in this file touches `cloudflare:workers`, `next/headers` or the network, so it can be
 * unit-tested in plain Node. The I/O half (JWT verification, D1 lookup) lives in `lib/auth.ts`.
 *
 * Security stance: every function here fails CLOSED. Unknown roles, malformed token maps and any
 * environment other than the literal string "development" all resolve to "no access".
 */

/** Roles in ascending order of privilege. */
export const ROLES = ["viewer", "member", "partner", "owner"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** Position in the privilege order; higher means more privileged. */
export function roleRank(role: Role): number {
  return ROLES.indexOf(role);
}

/** True when `actual` is at least as privileged as `required`. */
export function hasRole(actual: Role, required: Role): boolean {
  return roleRank(actual) >= roleRank(required);
}

/** An authentication or authorization failure with the HTTP status it maps to. */
export class AuthError extends Error {
  readonly status: 401 | 403 | 500;

  constructor(status: 401 | 403 | 500, message: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

/** Response-equivalent for an AuthError, for route handlers and middleware. */
export function authErrorResponse(error: AuthError): Response {
  return Response.json(
    { error: error.status === 401 ? "unauthorized" : error.status === 403 ? "forbidden" : "error" },
    {
      status: error.status,
      headers: { "cache-control": "private, no-store" },
    },
  );
}

/**
 * Parse the ACCESS_SERVICE_TOKENS secret: a JSON object mapping Access service-token
 * `client_id` to a member email. Anything malformed yields an empty map, so no service token
 * can authenticate. Emails are lower-cased and entries with non-string values are dropped.
 */
export function parseServiceTokens(raw: string | undefined | null): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!raw) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return map;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return map;
  for (const [clientId, email] of Object.entries(parsed)) {
    if (typeof email !== "string") continue;
    const normalized = normalizeEmail(email);
    if (clientId.length > 0 && normalized !== null) map.set(clientId, normalized);
  }
  return map;
}

/** Lower-case and trim an email; null when it is not plausibly an email address. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length > 0 && email.length <= 254 && email.includes("@") ? email : null;
}

export interface IdentityClaims {
  email?: unknown;
  common_name?: unknown;
}

export interface ResolvedIdentity {
  email: string;
  via: "user" | "service-token";
}

/**
 * Work out which member email a verified Access JWT speaks for.
 * - A human login carries an `email` claim.
 * - A service token carries `common_name` (the client_id) and no email; it is mapped through the
 *   ACCESS_SERVICE_TOKENS secret. Unmapped service tokens resolve to null (denied).
 */
export function resolveIdentity(
  claims: IdentityClaims,
  serviceTokens: ReadonlyMap<string, string>,
): ResolvedIdentity | null {
  const email = normalizeEmail(claims.email);
  if (email !== null) return { email, via: "user" };

  if (typeof claims.common_name === "string" && claims.common_name.length > 0) {
    const mapped = serviceTokens.get(claims.common_name);
    if (mapped !== undefined) return { email: mapped, via: "service-token" };
  }
  return null;
}

export type AuthPath =
  /** Local development only: act as DEV_USER_EMAIL, no JWT. */
  | { kind: "dev-bypass"; email: string | null }
  /** Verify the Cloudflare Access JWT. */
  | { kind: "verify-jwt" }
  /** No credentials in a non-development environment. */
  | { kind: "deny" };

/** Hostname (no port, no brackets) of a Host header value, lower-cased; null when unreadable. */
export function hostnameOf(host: string | null | undefined): string | null {
  if (!host) return null;
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end > 1 ? value.slice(1, end) : null;
  }
  const name = value.split(":")[0] ?? "";
  return name.length > 0 ? name : null;
}

/** True for localhost, 127.0.0.1 and [::1] only. Anything else (including lookalikes) is false. */
export function isLoopbackHost(host: string | null | undefined): boolean {
  const name = hostnameOf(host);
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

/**
 * The dev bypass needs ALL of: the literal environment "development", a Vite dev build
 * (`import.meta.env.DEV`, which is statically false in production builds), and a loopback
 * request host. A misconfigured ENVIRONMENT var on a deployed Worker therefore cannot open it.
 */
export function devBypassAllowed(input: {
  environment: string | undefined;
  isDevBuild: boolean;
  host: string | null | undefined;
}): boolean {
  return (
    input.environment === "development" && input.isDevBuild === true && isLoopbackHost(input.host)
  );
}

/**
 * Decide how to authenticate a request. This is the ONLY place the dev bypass is decided.
 * The bypass requires `devBypassAllowed` AND no JWT to be present (a present JWT is always
 * verified, so Access can be exercised locally).
 */
export function decideAuthPath(input: {
  environment: string | undefined;
  hasToken: boolean;
  devUserEmail: string | undefined;
  /** `import.meta.env.DEV`. */
  isDevBuild: boolean;
  /** Request Host header. */
  host: string | null | undefined;
}): AuthPath {
  if (input.hasToken) return { kind: "verify-jwt" };
  if (devBypassAllowed(input)) {
    return { kind: "dev-bypass", email: normalizeEmail(input.devUserEmail) };
  }
  return { kind: "deny" };
}

/** True only for the literal environment "development". */
export function isDevelopment(environment: string | undefined): boolean {
  return environment === "development";
}

/** Highest role an automated (service-token) identity may hold, whatever the member row says. */
export const SERVICE_TOKEN_MAX_ROLE: Role = "partner";

/** Cap a service-token identity at partner; humans keep their member role. */
export function effectiveRole(role: Role, via: "user" | "service-token"): Role {
  return via === "service-token" && !hasRole(SERVICE_TOKEN_MAX_ROLE, role)
    ? SERVICE_TOKEN_MAX_ROLE
    : role;
}

/** Validate the Access team domain from config; rejects the TODO placeholder and URL tricks. */
export function validTeamDomain(value: string | undefined): string | null {
  if (!value) return null;
  const domain = value.trim().toLowerCase();
  if (domain.startsWith("todo")) return null;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)
    ? domain
    : null;
}

export interface Viewer {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** True when this identity came from the development bypass rather than a verified JWT. */
  isDevBypass: boolean;
  via: "user" | "service-token" | "dev-bypass";
}

/** The synthetic owner returned by the dev bypass when no member row exists. */
export function syntheticDevOwner(email: string | null): Viewer {
  return {
    id: "dev-bypass",
    name: "Dev Owner",
    email: email ?? "dev@localhost",
    role: "owner",
    isDevBypass: true,
    via: "dev-bypass",
  };
}
