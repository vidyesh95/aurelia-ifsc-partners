import { route } from "@/lib/api";
import { postExpense } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postExpense(ctx, await req.json()));
