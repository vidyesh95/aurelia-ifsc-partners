import { route } from "@/lib/api";
import { getTasks } from "@/lib/api-handlers";

export const GET = route("member", (ctx, req) => getTasks(ctx, req.url.searchParams));
