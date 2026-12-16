import { ConfigError } from "./errors.ts";

/** Vite's default dev port; apps/ops does not override it in vite.config.ts. */
export const DEFAULT_BASE_URL = "http://localhost:5173";

export interface Config {
  baseUrl: string;
  clientId?: string;
  clientSecret?: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function normalizeBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new ConfigError(`Invalid base URL: "${input}"`, "Set OPS_BASE_URL or pass --base-url.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`Base URL must be http(s), got "${url.protocol}//"`);
  }
  return url.toString().replace(/\/+$/, "");
}

export function resolveConfig(
  env: Record<string, string | undefined>,
  baseUrlFlag?: string,
): Config {
  const raw = baseUrlFlag?.trim() || env.OPS_BASE_URL?.trim() || DEFAULT_BASE_URL;
  const baseUrl = normalizeBaseUrl(raw);

  const clientId = env.CF_ACCESS_CLIENT_ID?.trim() || undefined;
  const clientSecret = env.CF_ACCESS_CLIENT_SECRET?.trim() || undefined;
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new ConfigError(
      "CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must be set together.",
      "Set both (a Cloudflare Access service token), or neither for local development.",
    );
  }
  if (clientSecret && new URL(baseUrl).protocol === "http:") {
    const host = new URL(baseUrl).hostname;
    if (!LOCAL_HOSTS.has(host)) {
      throw new ConfigError(
        `Refusing to send the service token over plain http to ${host}.`,
        "Use an https:// OPS_BASE_URL.",
      );
    }
  }
  return {
    baseUrl,
    ...(clientId && clientSecret ? { clientId, clientSecret } : {}),
  };
}
