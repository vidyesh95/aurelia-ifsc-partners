import { route } from "@/lib/api";
import { postWorkLog } from "@/lib/api-handlers";

export const POST = route("member", async (ctx, req) => postWorkLog(ctx, await req.json()));
