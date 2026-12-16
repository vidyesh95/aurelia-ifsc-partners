import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";

/**
 * Local D1 database id. MUST equal `LOCAL_DB_ID` in packages/db/src/seed/apply-local.ts (the
 * source of truth for the root `db:*:local` scripts); `src/config.test.ts` checks that.
 * Duplicated here because the config is loaded by cf/Vite outside the workspace TS graph and
 * apply-local.ts pulls in node:child_process.
 */
const LOCAL_DB_ID = "a07e1a00-0000-4000-8000-0000000a0001";

/**
 * Aurelia Jobs worker: Razorpay webhook, cron jobs and the RPC entrypoint used by the ops
 * dashboard (`JobsRpc`, reachable only through a service binding).
 *
 * Cron expressions are UTC (IST = UTC+5:30):
 *   30 20 * * *  daily            02:00 IST  KPI snapshots + rule insights
 *   30 21 * * 0  Sunday 21:30 UTC = Monday 03:00 IST  weekly AI digest
 *   * 21-23 * * 0  every minute 21:00-23:59 UTC on Sunday = Monday 02:30-05:29 IST (180 ticks)
 *                weekly backup to B2. Starts on the first tick, resumes on later ones. It runs in tiny
 *                slices (500 rows per tick, so 180 x 500 = 90,000 rows per week) because the free
 *                plan gives each invocation only 10 ms CPU (src/backup.ts). A finished backup
 *                costs one D1 read per remaining tick. The daily job warns if it did not finish.
 * Keep these in sync with the `CRON_*` constants in src/crons.ts (a test checks that).
 */
export default defineConfig(({ mode }) => ({
  worker: defineWorker({
    name: "aurelia-jobs",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-12-16",
    compatibilityFlags: ["nodejs_compat"],
    exports: {
      default: exports.worker(),
      JobsRpc: exports.worker(),
    },
    triggers: [
      triggers.scheduled({ schedule: "30 20 * * *" }),
      triggers.scheduled({ schedule: "30 21 * * SUN" }),
      triggers.scheduled({ schedule: "* 21-23 * * SUN" }),
    ],
    env: {
      // Production id comes from `cf d1 create aurelia-ops`.
      // Must be the SAME database ops binds. Locally both share
      // `.local-state/` (see vite.config.ts), keyed by this binding.
      DB: bindings.d1({
        name: "aurelia-ops",
        id: mode === "development" ? LOCAL_DB_ID : "5e0dddf7-1620-4282-a80d-14bbf63925d4",
      }),
      // Backups. Production writes them to a private Backblaze B2 bucket (B2_* below); R2 is
      // never bound in production. `vp dev` binds a simulated R2 bucket (no account needed) and
      // the code uses it only while B2 is not configured.
      BACKUPS: mode === "development" ? bindings.r2({ name: "aurelia-backups" }) : undefined,
      // Workers AI has no local simulation: with the binding present, `vp dev` insists on a
      // Cloudflare login (CLOUDFLARE_API_TOKEN). So it is left out in development; the digest
      // then logs "AI binding not available" and returns zero counts.
      AI: mode === "development" ? undefined : bindings.ai(),

      ENVIRONMENT: bindings.text(mode === "development" ? "development" : "production"),
      // Weekly digest model. Kept as text vars so it can change without code edits. gpt-oss-120b
      // is the strongest model available on the Workers AI FREE plan (128k context, function
      // calling, reasoning; about 370 neurons per run vs 10k/day free). The digest uses forced
      // function calling for structured output. DeepSeek V4.x, Kimi K2.6+ and GLM-5.x need
      // Workers Paid or AI Gateway credits, so they are not used here.
      AI_MODEL: bindings.text("@cf/openai/gpt-oss-120b"),
      // Used only when the primary call errors or returns nothing usable (JSON mode).
      AI_FALLBACK_MODEL: bindings.text("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
      AI_GATEWAY_ID: bindings.text("aurelia"),

      // Primary digest provider: Gemini through AI Gateway (provider google-ai-studio), used
      // only when GEMINI_API_KEY is set; otherwise (or on any error, e.g. credit exhausted) the
      // digest falls through to Workers AI above. gemini-3.5-flash-lite is the cheapest current
      // Flash-tier model with structured output (docs: ai.google.dev/gemini-api/docs/models):
      // $0.30 per 1M input tokens, $2.50 per 1M output tokens (thinking included), about
      // $0.01 per digest. Gemini 3.6/3.8 Flash cost more and are not needed for a short digest.
      GEMINI_MODEL: bindings.text("gemini-3.5-flash-lite"),

      // Backblaze B2 (S3-compatible API), production only. Until all of these are real values the
      // weekly backup skips with a warning (D1 Time Travel remains the recovery path): the code
      // treats a `TODO...` text value or a blank/`none` secret as "not configured".
      // TODO(provisioning): from the bucket page in the Backblaze console, see
      // docs/playbooks/cloudflare-setup.md ("Backblaze B2 storage").
      B2_S3_ENDPOINT:
        mode === "development"
          ? undefined
          : bindings.text("https://s3.eu-central-003.backblazeb2.com"),
      B2_REGION: mode === "development" ? undefined : bindings.text("eu-central-003"),
      B2_BUCKET: mode === "development" ? undefined : bindings.text("aurelia-ifsc-partners"),
      // Optional extra namespace in front of every key. Backup keys already start with
      // `backups/`, so leave this empty unless the bucket is shared with something else.
      B2_PREFIX: mode === "development" ? undefined : bindings.text(""),
      // Typed by the founder (first deploy: `--secrets-file`; later `node_modules/.bin/cf workers
      // secrets update B2_KEY_ID --worker aurelia-jobs --type secret_text`, typing the value at
      // the prompt, never `--text`). Use an application key restricted to the bucket (and to the
      // `backups/` prefix). `cf deploy` requires every secret; `none` keeps backups off. Not bound
      // in development: not needed there and `vp dev` must not demand it.
      B2_KEY_ID: mode === "development" ? undefined : bindings.secret(),
      B2_APPLICATION_KEY: mode === "development" ? undefined : bindings.secret(),

      // Production, after the Worker exists (the first deploy needs `--secrets-file`; see
      // docs/playbooks/cloudflare-setup.md): `cf workers secrets update RAZORPAY_WEBHOOK_SECRET
      // --worker aurelia-jobs --type secret_text`, typing the value at the prompt (never `--text`,
      // it lands in shell history). Locally: `.dev.vars` (see dev.vars.example).
      RAZORPAY_WEBHOOK_SECRET: bindings.secret(),
      // Functionally optional, but `cf deploy` treats every `bindings.secret()` as required (there
      // is no optional-secret option). Set it to the placeholder `none` to disable Gemini; the
      // code treats blank and `none` as no key (docs/playbooks/cloudflare-setup.md).
      GEMINI_API_KEY: bindings.secret(),
    },
  }),
}));
