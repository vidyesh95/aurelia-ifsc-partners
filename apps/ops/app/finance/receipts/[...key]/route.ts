import { env } from "cloudflare:workers";
import { AuthError, authErrorResponse, requireMember } from "@/lib/auth";
import { receiptStore, serveReceipt } from "@/lib/receipt-storage";

/** Receipts live in a private B2 bucket; this partner-only route is the only way to read them. */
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
  return serveReceipt(receiptStore(env), parts);
}
