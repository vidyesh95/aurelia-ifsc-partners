import { route } from "@/lib/api";
import { getKpis } from "@/lib/api-handlers";

export const GET = route("partner", (ctx) => getKpis(ctx));
