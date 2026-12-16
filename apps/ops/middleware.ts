import { env } from "cloudflare:workers";
import { NextResponse, type NextRequest } from "next/server";
import { devBypassAllowed } from "./lib/auth-core";

/**
 * Defence in depth, NOT the authorization layer.
 *
 * Cloudflare Access already sits in front of the Worker and injects `cf-access-jwt-assertion`
 * on every request it lets through. A request without it did not come through Access, so outside
 * development it is rejected here before any rendering happens. This only checks presence; the
 * signature, issuer, audience and member lookup happen in `lib/auth.ts`, which every server
 * action, route handler and data function calls via `requireMember()`.
 */
export function middleware(request: NextRequest) {
  const environment = (env as unknown as { ENVIRONMENT?: string }).ENVIRONMENT;
  if (
    devBypassAllowed({
      environment,
      isDevBuild: import.meta.env.DEV === true,
      host: request.headers.get("host"),
    })
  ) {
    return NextResponse.next();
  }

  if (!request.headers.get("cf-access-jwt-assertion")) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: { "cache-control": "private, no-store" } },
    );
  }
  return NextResponse.next();
}

export const config = {
  // Everything except immutable build assets (served without hitting the Worker anyway).
  // Anchored so that e.g. "/_next/static-evil" or "/favicon.icon" are still guarded.
  matcher: ["/((?!_next/static/|favicon\\.ico$).*)"],
};
