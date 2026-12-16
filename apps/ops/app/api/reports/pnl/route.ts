import { route } from "@/lib/api";
import { getPnl } from "@/lib/api-handlers";

export const GET = route("partner", (ctx, req) => getPnl(ctx, req.url.searchParams.get("fy")));
