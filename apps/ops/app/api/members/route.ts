import { route } from "@/lib/api";
import { getMembers } from "@/lib/api-handlers";

export const GET = route("viewer", (ctx) => getMembers(ctx));
