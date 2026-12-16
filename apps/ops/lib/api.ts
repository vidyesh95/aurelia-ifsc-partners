/**
 * Glue for JSON route handlers: authenticate FIRST (requireMember), build the service context,
 * run the handler, map every failure to `{ error, fieldErrors? }` with a proper status.
 * Handler logic itself lives in `api-handlers.ts` (pure of Next/Cloudflare, unit-tested).
 */
import { AuthError, authErrorResponse, requireMember, type Role, type Viewer } from "./auth";
import { getDb } from "./db";
import { toErrorResult } from "./errors";
import type { ServiceCtx } from "./services/ctx";

export interface ApiResult {
  status: number;
  body: unknown;
}

const HEADERS = { "cache-control": "private, no-store" } as const;

export function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: HEADERS });
}

export interface ApiRequest {
  url: URL;
  /** Read and parse the JSON body (size-capped); throws ServiceError(400) when invalid. */
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export function route(
  minRole: Role,
  handler: (ctx: ServiceCtx, req: ApiRequest) => Promise<ApiResult>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    let viewer: Viewer;
    try {
      viewer = await requireMember(minRole); // first, always
    } catch (error) {
      if (error instanceof AuthError) return authErrorResponse(error);
      console.error("[api] auth failure", error);
      return json(500, { error: "Authentication failed" });
    }
    try {
      const result = await handler({ db: getDb(), viewer }, makeRequest(request));
      return json(result.status, result.body);
    } catch (error) {
      const r = toErrorResult(error);
      return json(r.status, {
        error: r.error,
        ...(r.fieldErrors ? { fieldErrors: r.fieldErrors } : {}),
      });
    }
  };
}

const MAX_BODY = 1_100_000;

/**
 * CSRF guard: cross-site HTML forms can only send form-encoded or text/plain bodies, so
 * requiring a JSON or CSV content type makes cookie-authenticated browser forgery impossible.
 */
function requireContentType(request: Request, allowed: readonly string[]): void {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!allowed.includes(type)) {
    throw new RangeError(`Content-Type must be ${allowed.join(" or ")}`);
  }
}

async function readBody(request: Request): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) throw new RangeError("Request body is too large");
  const text = await request.text();
  if (text.length > MAX_BODY) throw new RangeError("Request body is too large");
  return text;
}

function makeRequest(request: Request): ApiRequest {
  return {
    url: new URL(request.url),
    text: () => {
      requireContentType(request, ["text/csv"]);
      return readBody(request);
    },
    async json() {
      requireContentType(request, ["application/json"]);
      const text = await readBody(request);
      try {
        const value: unknown = JSON.parse(text);
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          throw new Error("not an object");
        }
        return value;
      } catch {
        throw new RangeError("Body must be a JSON object");
      }
    },
  };
}
