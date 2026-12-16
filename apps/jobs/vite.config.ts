import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    cloudflare({
      // Share local D1/R2 state with apps/ops and `cf d1 ... --local --persist-to .local-state`.
      // Resolved relative to the Vite root (apps/jobs) and written to `<path>/v3`.
      persistState: { path: "../../.local-state" },
    }),
  ],
});
