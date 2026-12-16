import { bindings, defineConfig, defineWorker } from "cf/config";

/**
 * Fixed local D1 id. Duplicated from `LOCAL_DB_ID` in packages/db/src/seed/apply-local.ts
 * (a db test keeps that one in sync with the root `db:*:local` scripts); keep the two equal.
 */
const LOCAL_DB_ID = "a07e1a00-0000-4000-8000-0000000a0001";

/**
 * R2 is not enabled on the Cloudflare account yet (it needs a payment method). While false, the
 * production config has no RECEIPTS binding: receipt upload is hidden and rejected, and the
 * receipt route answers 503. Flip to true after enabling R2 in the dashboard and creating the
 * bucket (docs/playbooks/cloudflare-setup.md, "R2 (later)"). `vp dev` always binds R2: the
 * local simulator needs no account.
 */
const R2_ENABLED = false;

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

        RECEIPTS:
          isDevelopment || R2_ENABLED ? bindings.r2({ name: "aurelia-receipts" }) : undefined,

        // RPC service binding to the jobs Worker (apps/jobs, entrypoint class `JobsRpc`):
        //   generateInsights({ actorId }) -> { insights, ideas, model }
        //   runDailyRules() -> { insights, snapshots }
        // Deploy aurelia-jobs first: a service binding to a missing Worker fails the deploy.
        JOBS: bindings.worker({ worker: "aurelia-jobs", exportName: "JobsRpc" }),

        ENVIRONMENT: bindings.text(isDevelopment ? "development" : "production"),

        // Cloudflare Access (Zero Trust) application that fronts this Worker.
        // TODO(provisioning): team domain, e.g. "aurelia.cloudflareaccess.com".
        ACCESS_TEAM_DOMAIN: bindings.text("TODO-your-team.cloudflareaccess.com"),
        // TODO(provisioning): the Access application's AUD tag (Zero Trust > Access > Applications).
        ACCESS_AUD: bindings.text("TODO-access-application-aud-tag"),

        // Development only. Not bound at all in production builds.
        DEV_USER_EMAIL: isDevelopment ? bindings.text("demo.founder.a@example.com") : undefined,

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
