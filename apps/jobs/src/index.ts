import { createDb, type Db } from "@aurelia/db";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { runAiDigest, type AiDigestResult, type AiLike, type GeminiOptions } from "./ai-digest.ts";
import { backupsBucket } from "./backup.ts";
import { runScheduled, type CronDeps } from "./crons.ts";
import { runDaily, type DailyResult } from "./daily.ts";
import { routeRequest } from "./router.ts";

/** Adapt the Workers AI binding to the minimal `AiLike` the jobs are written against. */
function requireAi(env: Env): NonNullable<Env["AI"]> {
  // Absent in local dev (Workers AI has no local simulation; see cloudflare.config.ts).
  if (!env.AI) throw new Error("AI binding not available in this environment");
  return env.AI;
}

function aiOf(env: Env): AiLike {
  return {
    run: async (model, inputs, options) =>
      requireAi(env).run(model as never, inputs as never, options as never),
  };
}

/**
 * Send a Gemini `generateContent` request through the AI Gateway binding (provider
 * `google-ai-studio`). The binding needs no account id; the key travels in `x-goog-api-key`.
 */
function geminiOf(env: Env): GeminiOptions {
  return {
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL,
    send: ({ model, apiKey, body, signal }) =>
      requireAi(env)
        .gateway(env.AI_GATEWAY_ID)
        .run(
          {
            provider: "google-ai-studio",
            endpoint: `v1beta/models/${model}:generateContent`,
            headers: { "content-type": "application/json", "x-goog-api-key": apiKey } as never,
            query: body,
          },
          { signal },
        ),
  };
}

function cronDeps(env: Env, db: Db): CronDeps {
  return {
    db,
    d1: env.DB,
    bucket: backupsBucket(env),
    ai: aiOf(env),
    gemini: geminiOf(env),
    aiModel: env.AI_MODEL,
    aiFallbackModel: env.AI_FALLBACK_MODEL,
    aiGatewayId: env.AI_GATEWAY_ID,
  };
}

/**
 * Public surface: only POST /webhooks/razorpay (everything else is a bare 404/405) and the cron
 * handler. Nothing else is reachable over HTTP.
 */
export default {
  async fetch(request, env): Promise<Response> {
    return routeRequest(request, () => ({
      db: createDb(env.DB),
      secret: env.RAZORPAY_WEBHOOK_SECRET,
    }));
  },

  async scheduled(controller, env): Promise<void> {
    await runScheduled(controller.cron, cronDeps(env, createDb(env.DB)));
  },
} satisfies ExportedHandler<Env>;

const generateInsightsArgs = z.object({ actorId: z.string().min(1).nullable() });

/**
 * RPC used by the ops dashboard through a service binding. Not an HTTP route: named
 * entrypoints are only reachable via bindings, never from the public internet.
 */
export class JobsRpc extends WorkerEntrypoint<Env> {
  /** Run the AI digest now. On AI failure returns zero counts (never throws). */
  async generateInsights(opts: { actorId: string | null }): Promise<AiDigestResult> {
    const { actorId } = generateInsightsArgs.parse(opts);
    return runAiDigest(createDb(this.env.DB), aiOf(this.env), {
      actorId,
      gemini: geminiOf(this.env),
      model: this.env.AI_MODEL,
      fallbackModel: this.env.AI_FALLBACK_MODEL,
      gatewayId: this.env.AI_GATEWAY_ID,
    });
  }

  /** Re-run the daily rules + KPI snapshot now. Idempotent. */
  async runDailyRules(): Promise<DailyResult> {
    return runDaily(createDb(this.env.DB));
  }
}
