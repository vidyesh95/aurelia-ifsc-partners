import type { Config } from "./config.ts";
import { ApiError, AUTH_HINT, CliError, ConfigError, type FieldErrors } from "./errors.ts";

export const REDACTED = "[redacted]";
const SECRET_HEADER = "cf-access-client-secret";

export interface RequestSpec {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string | undefined>;
  /** JSON body (serialised) or raw text body with `contentType`. */
  json?: unknown;
  text?: string;
  contentType?: string;
}

export interface BuiltRequest {
  url: string;
  init: RequestInit & { headers: Record<string, string> };
}

export function buildRequest(config: Config, spec: RequestSpec): BuiltRequest {
  const url = new URL(config.baseUrl + spec.path);
  for (const [key, value] of Object.entries(spec.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "aurelia-ops-cli",
  };
  if (config.clientId && config.clientSecret) {
    headers["CF-Access-Client-Id"] = config.clientId;
    headers["CF-Access-Client-Secret"] = config.clientSecret;
  }
  let body: string | undefined;
  if (spec.json !== undefined) {
    body = JSON.stringify(spec.json);
    headers["content-type"] = "application/json";
  } else if (spec.text !== undefined) {
    body = spec.text;
    headers["content-type"] = spec.contentType ?? "text/plain";
  }
  return {
    url: url.toString(),
    init: {
      method: spec.method,
      headers,
      // Access answers unauthenticated requests with a redirect to its login page: surface it.
      redirect: "manual",
      ...(body !== undefined ? { body } : {}),
    },
  };
}

/** Copy of the headers that is safe to print: the service-token secret is replaced. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, k.toLowerCase() === SECRET_HEADER ? REDACTED : v]),
  );
}

/** Remove the secret from any free text (URLs, error messages) as a last line of defence. */
export function scrubSecret(text: string, secret: string | undefined): string {
  return secret ? text.split(secret).join(REDACTED) : text;
}

export interface ApiClientOptions {
  config: Config;
  fetch?: typeof fetch;
  verbose?: boolean;
  log?: (line: string) => void;
  timeoutMs?: number;
}

export class ApiClient {
  readonly #config: Config;
  readonly #fetch: typeof fetch;
  readonly #verbose: boolean;
  readonly #log: (line: string) => void;
  readonly #timeoutMs: number;

  constructor(options: ApiClientOptions) {
    this.#config = options.config;
    this.#fetch = options.fetch ?? fetch;
    this.#verbose = options.verbose ?? false;
    this.#log = options.log ?? (() => {});
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  get<T>(path: string, query?: Record<string, string | undefined>): Promise<T> {
    return this.#request<T>({ method: "GET", path, ...(query ? { query } : {}) });
  }

  post<T>(path: string, json: unknown, query?: Record<string, string | undefined>): Promise<T> {
    return this.#request<T>({ method: "POST", path, json, ...(query ? { query } : {}) });
  }

  postText<T>(
    path: string,
    text: string,
    contentType: string,
    query?: Record<string, string | undefined>,
  ): Promise<T> {
    return this.#request<T>({
      method: "POST",
      path,
      text,
      contentType,
      ...(query ? { query } : {}),
    });
  }

  async #request<T>(spec: RequestSpec): Promise<T> {
    const { url, init } = buildRequest(this.#config, spec);
    const secret = this.#config.clientSecret;
    const started = Date.now();

    if (this.#verbose) {
      this.#log(`> ${spec.method} ${scrubSecret(url, secret)}`);
      for (const [k, v] of Object.entries(redactHeaders(init.headers))) this.#log(`> ${k}: ${v}`);
      if (spec.json !== undefined) this.#log(`> ${scrubSecret(JSON.stringify(spec.json), secret)}`);
      else if (spec.text !== undefined)
        this.#log(`> <${spec.text.length} chars of ${spec.contentType}>`);
    }

    let response: Response;
    try {
      response = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(this.#timeoutMs) });
    } catch (err) {
      const reason = scrubSecret(err instanceof Error ? err.message : String(err), secret);
      const detail = describeCause(err);
      const cause = detail ? ` (${scrubSecret(detail, secret)})` : "";
      throw new ConfigError(
        `Could not reach ${this.#config.baseUrl}: ${reason}${cause}`,
        "Is the ops app running, and is OPS_BASE_URL / --base-url correct?",
      );
    }

    const text = await response.text();
    if (this.#verbose) {
      this.#log(`< ${response.status} ${response.statusText} (${Date.now() - started}ms)`);
      if (text)
        this.#log(
          `< ${scrubSecret(text.length > 2000 ? `${text.slice(0, 2000)}...` : text, secret)}`,
        );
    }

    if (response.status >= 300 && response.status < 400) {
      throw new CliError(
        `Redirected to ${response.headers.get("location") ?? "another URL"} instead of getting an API response`,
        { exitCode: 2, status: response.status, hint: AUTH_HINT },
      );
    }

    const parsed = parseBody(text);
    if (!response.ok) {
      const message =
        (isRecord(parsed.value) && typeof parsed.value.error === "string"
          ? parsed.value.error
          : undefined) ??
        (response.statusText || `Request failed with status ${response.status}`);
      const fieldErrors =
        isRecord(parsed.value) && isRecord(parsed.value.fieldErrors)
          ? (parsed.value.fieldErrors as FieldErrors)
          : undefined;
      throw new ApiError(response.status, scrubSecret(message, secret), fieldErrors);
    }
    if (!parsed.ok) {
      const html = /html/i.test(response.headers.get("content-type") ?? "");
      throw new CliError(
        `Expected JSON from ${spec.path} but got ${html ? "an HTML page" : "something else"}`,
        {
          exitCode: 2,
          status: response.status,
          hint: html
            ? `${AUTH_HINT} Also confirm the base URL points at the ops app.`
            : "Confirm the base URL points at the ops app.",
        },
      );
    }
    return parsed.value as T;
  }
}

/** Node's fetch hides the useful part (ECONNREFUSED, ENOTFOUND, ...) in `cause`, sometimes nested. */
function describeCause(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  if (!(cause instanceof Error)) return "";
  const nested = cause instanceof AggregateError ? cause.errors[0] : undefined;
  const source = nested instanceof Error ? nested : cause;
  const code = (source as NodeJS.ErrnoException).code;
  return [code, source.message].filter(Boolean).join(" ");
}

function parseBody(text: string): { ok: true; value: unknown } | { ok: false; value: undefined } {
  if (text.trim() === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
