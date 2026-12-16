import { cloudflare } from "@cloudflare/vite-plugin";
import vinext from "vinext";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    vinext(),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
      // Share local D1/R2 state with apps/jobs and `cf d1 migrations apply --local`.
      // Resolved relative to the Vite root (apps/ops) and written to `<path>/v3`,
      // so the repo-root dir is `.local-state/v3`. With cf from the repo root use:
      //   cf d1 migrations apply aurelia-ops --local --persist-to .local-state
      persistState: { path: "../../.local-state" },
    }),
  ],
});
