import { env } from "cloudflare:workers";
import { ServiceError } from "./errors";

/** RPC surface of apps/jobs (`JobsRpc`). */
interface JobsRpc {
  generateInsights(opts: {
    actorId: string | null;
  }): Promise<{ insights: number; ideas: number; model: string }>;
}

/**
 * Ask the jobs Worker to run the AI digest now. Fails with a plain message when the jobs
 * Worker is not deployed or not reachable (service binding missing, RPC error).
 */
export async function generateInsightsNow(
  actorId: string | null,
): Promise<{ insights: number; ideas: number; model: string }> {
  const jobs = (env as unknown as { JOBS?: JobsRpc }).JOBS;
  if (!jobs || typeof jobs.generateInsights !== "function") {
    throw new ServiceError(
      503,
      "The jobs Worker is not connected yet, so insights cannot be generated here.",
    );
  }
  try {
    return await jobs.generateInsights({ actorId });
  } catch (error) {
    console.error("[jobs] generateInsights failed", error);
    throw new ServiceError(
      503,
      "Could not reach the jobs Worker. Check that aurelia-jobs is deployed, then try again.",
    );
  }
}
