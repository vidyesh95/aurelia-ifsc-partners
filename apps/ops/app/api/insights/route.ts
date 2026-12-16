import { route } from "@/lib/api";
import { postInsight } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postInsight(ctx, await req.json()));
