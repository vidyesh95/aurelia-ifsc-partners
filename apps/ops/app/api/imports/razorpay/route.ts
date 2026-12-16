import { route } from "@/lib/api";
import { parseImportQuery, postRazorpayImport } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) =>
  postRazorpayImport(ctx, await req.text(), parseImportQuery(req.url.searchParams)),
);
