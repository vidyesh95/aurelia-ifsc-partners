import { bindings, defineConfig, defineWorker } from "cf/config";

/**
 * Fixed local D1 id. Duplicated from `LOCAL_DB_ID` in packages/db/src/seed/apply-local.ts
 * (a db test keeps that one in sync with the root `db:*:local` scripts); keep the two equal.
 */
const LOCAL_DB_ID = "a07e1a00-0000-4000-8000-0000000a0001";

/**
 * Aurelia Ops worker.
 *
 * Security note on `mode`: the dev auth bypass is enabled ONLY when the config is
 * evaluated in Vite's `development` mode (`vp dev`). Any other value, including
 * `undefined` (cf tooling), `test`, `staging` and `production`, resolves to
 * ENVIRONMENT=production and DEV_USER_EMAIL is not even bound. That makes the
 * insecure direction opt-in rather than the fallback.
 */
export default defineConfig(({ mode }) => {
  const isDevelopment = mode === "development";

  return {
    worker: defineWorker({
      name: "aurelia-ops",
      entrypoint: "vinext/server/fetch-handler",
      compatibilityDate: "2026-12-16",
      compatibilityFlags: ["nodejs_compat"],
      // Served only on the custom domain (the qatoto.com zone is on this account). No
      // workers.dev or version/preview URLs, so the Access-protected hostname is the only way in;
      // keep it listed as a destination of the "Aurelia Ops" Access application.
      domains: isDevelopment ? undefined : ["aurelia.qatoto.com"],
      workersDev: false,
      previewUrls: false,
      assets: {
        htmlHandling: "none",
        notFoundHandling: "none",
        runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
      },
      env: {
        ASSETS: bindings.assets(),

        // Local development uses a FIXED database id shared with `pnpm db:setup:local`,
        // `pnpm db:seed:demo:local` and apps/jobs (the Vite plugin requires an id). Production
        // uses the real id.
        DB: bindings.d1({
          name: "aurelia-ops",
          id: isDevelopment ? LOCAL_DB_ID : "5e0dddf7-1620-4282-a80d-14bbf63925d4",
        }),

        // Receipts. Production stores them in a private Backblaze B2 bucket (B2_* below); R2 is
        // never bound in production. `vp dev` binds a simulated R2 bucket (no account needed)
        // and the code uses it only while B2 is not configured.
        RECEIPTS: isDevelopment ? bindings.r2({ name: "aurelia-receipts" }) : undefined,

        // RPC service binding to the jobs Worker (apps/jobs, entrypoint class `JobsRpc`):
        //   generateInsights({ actorId }) -> { insights, ideas, model }
        //   runDailyRules() -> { insights, snapshots }
        // Deploy aurelia-jobs first: a service binding to a missing Worker fails the deploy.
        JOBS: bindings.worker({ worker: "aurelia-jobs", exportName: "JobsRpc" }),

        ENVIRONMENT: bindings.text(isDevelopment ? "development" : "production"),

        // Cloudflare Access (Zero Trust) application that fronts this Worker.
        // Team domain of the Zero Trust organization (account-wide).
        ACCESS_TEAM_DOMAIN: bindings.text("qatoto.cloudflareaccess.com"),
        // AUD tag of the "Aurelia Ops" Access application (not a secret: every Access JWT carries it).
        ACCESS_AUD: bindings.text(
          "1ac4498e0e01b44e682b4a5126813c3172be39e667496291d5fd3879d4ac8b05",
        ),

        // Development only. Not bound at all in production builds.
        DEV_USER_EMAIL: isDevelopment ? bindings.text("demo.founder.a@example.com") : undefined,

        // Backblaze B2 (S3-compatible API), production only. Storage stays off (receipt field
        // hidden, uploads and downloads answer 503) until all of these are real values: the code
        // treats a `TODO...` text value or a blank/`none` secret as "not configured".
        // From the bucket page in the Backblaze console, see
        // docs/playbooks/cloudflare-setup.md ("Backblaze B2 storage").
        B2_S3_ENDPOINT: isDevelopment
          ? undefined
          : bindings.text("https://s3.eu-central-003.backblazeb2.com"),
        B2_REGION: isDevelopment ? undefined : bindings.text("eu-central-003"),
        B2_BUCKET: isDevelopment ? undefined : bindings.text("aurelia-ifsc-partners"),
        // Optional extra namespace in front of every key. Receipt keys already start with
        // `receipts/`, so leave this empty unless the bucket is shared with something else.
        B2_PREFIX: isDevelopment ? undefined : bindings.text(""),
        // Typed by the founder (first deploy: `--secrets-file`; later `node_modules/.bin/cf
        // workers secrets update B2_KEY_ID --worker aurelia-ops --type secret_text`, typing the
        // value at the prompt, never `--text`). Use an application key restricted to the bucket
        // (and to the `receipts/` prefix). `cf deploy` requires every secret; `none` keeps
        // storage off. Not bound in development: not needed there and `vp dev` must not demand it.
        B2_KEY_ID: isDevelopment ? undefined : bindings.secret(),
        B2_APPLICATION_KEY: isDevelopment ? undefined : bindings.secret(),

        // JSON map of Access service-token client_id -> member email, used by the CLI.
        // Production, after the Worker exists (the first deploy needs `--secrets-file`; see
        // docs/playbooks/cloudflare-setup.md): `cf workers secrets update ACCESS_SERVICE_TOKENS
        // --worker aurelia-ops --type secret_text`, typing the value at the prompt (never
        // `--text`, it lands in shell history). Locally: `.dev.vars`. Never committed.
        // `cf deploy` requires it; `{}` is a valid value when no CLI token is mapped yet.
        ACCESS_SERVICE_TOKENS: bindings.secret(),
      },
    }),
  };
});
