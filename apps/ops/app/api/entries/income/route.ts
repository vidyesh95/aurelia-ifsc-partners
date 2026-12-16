import { route } from "@/lib/api";
import { postIncome } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postIncome(ctx, await req.json()));
