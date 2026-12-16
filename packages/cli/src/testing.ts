import type { Deps } from "./runtime.ts";

export interface FakeCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export interface Harness {
  deps: Deps;
  calls: FakeCall[];
  out: string[];
  err: string[];
  exitCode: () => number | undefined;
}

type Responder = (call: FakeCall) => {
  status?: number;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
};

/** Test double for `Deps`: mocked fetch, captured output, no network or terminal. */
export function makeHarness(responder: Responder, overrides: Partial<Deps> = {}): Harness {
  const calls: FakeCall[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let code: number | undefined;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: FakeCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const r = responder(call);
    const status = r.status ?? 200;
    const body = r.raw ?? JSON.stringify(r.body ?? null);
    return new Response(status === 204 ? null : body, {
      status,
      headers: { "content-type": "application/json", ...r.headers },
    });
  }) as typeof fetch;

  const deps: Deps = {
    env: {},
    fetch: fakeFetch,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    stdinIsTTY: false,
    confirm: async () => false,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    setExitCode: (c) => {
      code = c;
    },
    now: () => new Date("2026-12-16T10:00:00Z"),
    ...overrides,
  };
  return { deps, calls, out, err, exitCode: () => code };
}
