import { route } from "@/lib/api";
import { postCapital } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postCapital(ctx, await req.json()));
