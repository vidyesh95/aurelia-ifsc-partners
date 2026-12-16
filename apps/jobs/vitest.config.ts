import { defineConfig } from "vite-plus";

// Plain Vitest config so the root Vitest project does NOT load vite.config.ts, which pulls in
// the Cloudflare plugin (workerd). Tests run in Node against the node:sqlite D1 shim.
export default defineConfig({
  test: {
    name: "jobs",
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", ".cloudflare/**", "dist/**"],
  },
});
