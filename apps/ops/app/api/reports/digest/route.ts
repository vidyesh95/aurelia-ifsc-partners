import { route } from "@/lib/api";
import { getDigest } from "@/lib/api-handlers";

export const GET = route("partner", (ctx) => getDigest(ctx));
