import { empty } from "./http.ts";
import { handleRazorpayWebhook, type WebhookDeps } from "./razorpay.ts";

export const WEBHOOK_PATH = "/webhooks/razorpay";

/**
 * The only public HTTP surface: POST /webhooks/razorpay. Everything else is a bare 404 and a
 * wrong method on the webhook path is a bare 405. `getDeps` is lazy so unrelated requests never
 * touch the database binding.
 */
export async function routeRequest(
  request: Request,
  getDeps: () => WebhookDeps,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname !== WEBHOOK_PATH) return empty(404);
  if (request.method !== "POST") return empty(405, { allow: "POST" });
  return handleRazorpayWebhook(request, getDeps());
}
