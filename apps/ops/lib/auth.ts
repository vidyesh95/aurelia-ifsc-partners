import { env } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { headers } from "next/headers";
import { cache } from "react";
import {
  AuthError,
  authErrorResponse,
  decideAuthPath,
  effectiveRole,
  hasRole,
  isRole,
  normalizeEmail,
  parseServiceTokens,
  resolveIdentity,
  syntheticDevOwner,
  validTeamDomain,
  type Role,
  type Viewer,
} from "./auth-core";

export { AuthError, authErrorResponse, hasRole, ROLES, type Role, type Viewer } from "./auth-core";

/**
 * Authentication for the ops dashboard.
 *
 * The Worker sits behind Cloudflare Access. Access injects a signed JWT in the
 * `cf-access-jwt-assertion` header for browsers AND for service tokens (the CLI). We never trust
 * that header without verifying signature, issuer and audience against the team's JWKS.
 *
 * Call `requireMember()` inside EVERY server action, route handler and data-access function.
 * Server actions are public POST endpoints: the layout and middleware do not protect them.
 */

const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/**
 * Loose view of the bindings this module reads. The generated `Env` type reflects whichever
 * Vite mode generated it (DEV_USER_EMAIL is only bound in development), so read through a
 * deliberately wide type instead of relying on literal unions.
 */
interface AuthBindings {
  DB: D1Database;
  ENVIRONMENT: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  DEV_USER_EMAIL?: string;
  ACCESS_SERVICE_TOKENS?: string;
}

function bindings(): AuthBindings {
  return env as unknown as AuthBindings;
}

/** JWKS keyed by team domain, cached for the isolate's lifetime (jose also caches keys). */
let cachedJwks: { domain: string; jwks: ReturnType<typeof createRemoteJWKSet> } | undefined;

function getJwks(domain: string): ReturnType<typeof createRemoteJWKSet> {
  if (cachedJwks?.domain !== domain) {
    cachedJwks = {
      domain,
      jwks: createRemoteJWKSet(new URL(`https://${domain}/cdn-cgi/access/certs`)),
    };
  }
  return cachedJwks.jwks;
}

async function verifyAccessJwt(
  token: string,
): Promise<{ email: string; via: "user" | "service-token" }> {
  const b = bindings();
  const domain = validTeamDomain(b.ACCESS_TEAM_DOMAIN);
  const audience = b.ACCESS_AUD;
  if (domain === null || !audience || audience.startsWith("TODO")) {
    // Misconfiguration must never degrade into "allow".
    console.error("[auth] ACCESS_TEAM_DOMAIN / ACCESS_AUD are not configured");
    throw new AuthError(500, "Authentication is not configured");
  }

  let claims: Record<string, unknown>;
  try {
    const { payload } = await jwtVerify(token, getJwks(domain), {
      issuer: `https://${domain}`,
      audience,
      algorithms: ["RS256"],
    });
    claims = payload;
  } catch {
    throw new AuthError(401, "Invalid access token");
  }

  const identity = resolveIdentity(claims, parseServiceTokens(b.ACCESS_SERVICE_TOKENS));
  if (identity === null) throw new AuthError(403, "Identity is not mapped to a member");
  return identity;
}

interface MemberRow {
  id: string;
  name: string;
  email: string;
  role: string;
  active: number;
}

/** Column contract with @aurelia/db: members(id, name, email, role, active). */
async function findActiveMember(email: string): Promise<MemberRow | null> {
  return bindings()
    .DB.prepare("SELECT id, name, email, role, active FROM members WHERE email = ? AND active = 1")
    .bind(email)
    .first<MemberRow>();
}

async function resolveViewer(): Promise<Viewer> {
  const b = bindings();
  const requestHeaders = await headers();
  const token = requestHeaders.get(ACCESS_JWT_HEADER)?.trim() || null;

  const path = decideAuthPath({
    environment: b.ENVIRONMENT,
    hasToken: token !== null,
    devUserEmail: b.DEV_USER_EMAIL,
    isDevBuild: import.meta.env.DEV === true,
    host: requestHeaders.get("host"),
  });

  if (path.kind === "deny") throw new AuthError(401, "Missing access token");

  if (path.kind === "dev-bypass") {
    // Development only: ENVIRONMENT === "development" AND a Vite dev build AND a loopback host.
    let row: MemberRow | null = null;
    if (path.email !== null) {
      try {
        row = await findActiveMember(path.email);
      } catch {
        // Local DB may not be migrated yet; the synthetic owner keeps the UI usable.
        row = null;
      }
    }
    if (row !== null && isRole(row.role)) {
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        isDevBypass: true,
        via: "dev-bypass",
      };
    }
    return syntheticDevOwner(path.email);
  }

  // path.kind === "verify-jwt"
  const identity = await verifyAccessJwt(token as string);
  const email = normalizeEmail(identity.email);
  if (email === null) throw new AuthError(403, "Identity has no usable email");

  // Any D1 failure here propagates as a 500: fail closed, never fall back to allow.
  const row = await findActiveMember(email);
  if (row === null || !isRole(row.role)) {
    throw new AuthError(403, "Not an active member");
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    // A service token (the CLI) never exceeds partner, even when mapped to an owner.
    role: effectiveRole(row.role, identity.via),
    isDevBypass: false,
    via: identity.via,
  };
}

/** Per-request memoized resolution (React `cache`; a harmless no-op outside render). */
const resolveViewerCached = cache(async (): Promise<{ viewer: Viewer } | { error: AuthError }> => {
  try {
    return { viewer: await resolveViewer() };
  } catch (error) {
    if (error instanceof AuthError) return { error };
    // Unexpected failure (for example D1 down): deny with a 500, do not leak details.
    console.error("[auth] unexpected failure", error);
    return { error: new AuthError(500, "Authentication failed") };
  }
});

/** The authenticated member, or null when the request is not authenticated/authorized. */
export async function getViewer(): Promise<Viewer | null> {
  const result = await resolveViewerCached();
  return "viewer" in result ? result.viewer : null;
}

/**
 * Require an authenticated, active member with at least `minRole`.
 * Throws `AuthError` (401 unauthenticated, 403 forbidden, 500 misconfigured).
 * In route handlers prefer `withMember`, which turns the error into a Response.
 */
export async function requireMember(minRole: Role = "viewer"): Promise<Viewer> {
  const result = await resolveViewerCached();
  if ("error" in result) throw result.error;
  if (!hasRole(result.viewer.role, minRole)) {
    throw new AuthError(403, `Requires role ${minRole}`);
  }
  return result.viewer;
}

/** Wrap a route handler body: runs `requireMember` first and maps AuthError to a Response. */
export async function withMember(
  minRole: Role,
  handler: (viewer: Viewer) => Response | Promise<Response>,
): Promise<Response> {
  try {
    return await handler(await requireMember(minRole));
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }
}
