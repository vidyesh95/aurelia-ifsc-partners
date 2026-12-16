import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";

/**
 * Local D1 database id. MUST equal `LOCAL_DB_ID` in packages/db/src/seed/apply-local.ts (the
 * source of truth for the root `db:*:local` scripts); `src/config.test.ts` checks that.
 * Duplicated here because the config is loaded by cf/Vite outside the workspace TS graph and
 * apply-local.ts pulls in node:child_process.
 */
const LOCAL_DB_ID = "a07e1a00-0000-4000-8000-0000000a0001";

/**
 * R2 is not enabled on the Cloudflare account yet (it needs a payment method). While false, the
 * production config has no BACKUPS binding and the weekly backup cron skips with a warning; D1
 * Time Travel is the recovery path. Flip to true after enabling R2 in the dashboard and creating
 * the bucket (docs/playbooks/cloudflare-setup.md, "R2 (later)"). `vp dev` always binds R2: the
 * local simulator needs no account.
 */
const R2_ENABLED = false;

/**
 * Aurelia Jobs worker: Razorpay webhook, cron jobs and the RPC entrypoint used by the ops
 * dashboard (`JobsRpc`, reachable only through a service binding).
 *
 * Cron expressions are UTC (IST = UTC+5:30):
 *   30 20 * * *  daily            02:00 IST  KPI snapshots + rule insights
 *   30 21 * * 0  Sunday 21:30 UTC = Monday 03:00 IST  weekly AI digest
 *   * 21-23 * * 0  every minute 21:00-23:59 UTC on Sunday = Monday 02:30-05:29 IST (180 ticks)
 *                weekly R2 backup. Starts on the first tick, resumes on later ones. It runs in tiny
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
      triggers.scheduled({ schedule: "30 21 * * 0" }),
      triggers.scheduled({ schedule: "* 21-23 * * 0" }),
    ],
    env: {
      // Production id comes from `cf d1 create aurelia-ops`.
      // Must be the SAME database ops binds. Locally both share
      // `.local-state/` (see vite.config.ts), keyed by this binding.
      DB: bindings.d1({
        name: "aurelia-ops",
        id: mode === "development" ? LOCAL_DB_ID : "5e0dddf7-1620-4282-a80d-14bbf63925d4",
      }),
      BACKUPS:
        mode === "development" || R2_ENABLED ? bindings.r2({ name: "aurelia-backups" }) : undefined,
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
