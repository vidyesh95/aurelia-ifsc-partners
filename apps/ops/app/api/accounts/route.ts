import { route } from "@/lib/api";
import { getAccounts } from "@/lib/api-handlers";

export const GET = route("viewer", (ctx) => getAccounts(ctx));
