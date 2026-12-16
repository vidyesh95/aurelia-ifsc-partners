import { defineConfig } from "vite-plus";

// Plain Vitest config (mirrors apps/ops) so the root project does not need a vite.config.ts here.
export default defineConfig({
  test: {
    name: "cli",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
