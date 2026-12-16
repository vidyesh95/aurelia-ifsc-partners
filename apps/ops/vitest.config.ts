import { defineConfig } from "vite-plus";

// Plain Vitest config so the root Vitest project does NOT load vite.config.ts, which pulls in
// the vinext and Cloudflare plugins (workerd) and is not meant to run under Vitest.
export default defineConfig({
  test: {
    name: "ops",
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", ".cloudflare/**", "dist/**"],
  },
});
