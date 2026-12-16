import { ApiClient } from "./client.ts";
import { resolveConfig } from "./config.ts";
import { describeError, EXIT_OK } from "./errors.ts";

/** Everything with side effects, injectable so tests never touch the network or the terminal. */
export interface Deps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdinIsTTY: boolean;
  /** Ask a y/N question on the terminal. Only called when `stdinIsTTY`. */
  confirm: (question: string) => Promise<boolean>;
  readFile: (path: string) => Promise<string>;
  setExitCode: (code: number) => void;
  now: () => Date;
}

export interface GlobalFlags {
  json?: boolean;
  verbose?: boolean;
  "base-url"?: string;
}

export interface Context {
  deps: Deps;
  client: ApiClient;
  json: boolean;
  /** Print a result: raw JSON in `--json` mode, otherwise the human-readable text. */
  print: (data: unknown, text: () => string) => void;
  /** Informational text, hidden in `--json` mode so stdout stays machine-readable. */
  info: (text: string) => void;
}

export function createContext(deps: Deps, flags: GlobalFlags): Context {
  const json = Boolean(flags.json);
  const config = resolveConfig(deps.env, flags["base-url"]);
  const client = new ApiClient({
    config,
    fetch: deps.fetch,
    verbose: Boolean(flags.verbose),
    log: (line) => deps.stderr(line),
  });
  return {
    deps,
    client,
    json,
    print: (data, text) => deps.stdout(json ? JSON.stringify(data, null, 2) : text()),
    info: (text) => {
      if (!json) deps.stdout(text);
    },
  };
}

/** Run a command body; any error becomes a message on stderr plus the mapped exit code. */
export async function execute(
  deps: Deps,
  flags: GlobalFlags,
  body: (ctx: Context) => Promise<void>,
): Promise<void> {
  try {
    await body(createContext(deps, flags));
    deps.setExitCode(EXIT_OK);
  } catch (err) {
    const described = describeError(err);
    deps.stderr(flags.json ? JSON.stringify(described.json) : described.text);
    deps.setExitCode(described.exitCode);
  }
}
