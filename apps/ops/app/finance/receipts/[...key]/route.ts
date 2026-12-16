import { env } from "cloudflare:workers";
import { AuthError, authErrorResponse, requireMember } from "@/lib/auth";
import { receiptKeyFromParts } from "@/lib/receipt-keys";

/** Receipts live in a private R2 bucket; this partner-only route is the only way to read them. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ key: string[] }> },
): Promise<Response> {
  try {
    await requireMember("partner");
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }
  const { key: parts } = await params;
  // A malformed %-escape makes decodeURIComponent throw; that is a 404, not a 500.
  const key = receiptKeyFromParts(parts);
  if (key === null) return new Response("Not found", { status: 404 });
  const object = await env.RECEIPTS.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  const type = object.httpMetadata?.contentType ?? "application/octet-stream";
  return new Response(object.body, {
    headers: {
      "content-type": type,
      "content-disposition": `inline; filename="${key.split("/").pop()}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    },
  });
}
