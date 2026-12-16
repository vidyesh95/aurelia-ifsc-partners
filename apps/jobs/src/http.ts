/** Tiny response helpers. Error responses deliberately carry no detail. */

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Status-only response with an empty body (nothing for a scanner to learn from). */
export function empty(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, ...(headers ? { headers } : {}) });
}

/** Log an error without ever dumping request payloads. Only the error name/message. */
export function describeError(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const message = err instanceof Error ? err.message : String(err);
  return `${name}: ${message.slice(0, 300)}`;
}
