import { defineConfig } from "vite-plus";

const ignorePatterns = [
  "**/dist/**",
  "**/.cloudflare/**",
  "**/.wrangler/**",
  "**/node_modules/**",
  "packages/db/migrations/**",
  ".claude/**",
];

export default defineConfig({
  lint: {
    ignorePatterns,
  },
  fmt: {
    ignorePatterns,
  },
  test: {
    projects: ["packages/*", "apps/*"],
    passWithNoTests: true,
  },
});
