import { route } from "@/lib/api";
import { postDrawing } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postDrawing(ctx, await req.json()));
