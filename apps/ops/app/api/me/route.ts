import { route } from "@/lib/api";
import { getMe } from "@/lib/api-handlers";

/** Who am I? Used by the CLI to check its service token. Contract: `{ id, name, email, role }`. */
export const GET = route("viewer", async (ctx) => getMe(ctx));
