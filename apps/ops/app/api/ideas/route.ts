import { route } from "@/lib/api";
import { postIdea } from "@/lib/api-handlers";

export const POST = route("partner", async (ctx, req) => postIdea(ctx, await req.json()));
