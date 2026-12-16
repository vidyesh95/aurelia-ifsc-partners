import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Minimal `.env` parser (no dependency). Supports `KEY=value`, `export KEY=value`, `#` comments,
 * single quotes (literal), double quotes (with \n \r \t \" \\ escapes) and trailing ` # comment`
 * on unquoted values. Later duplicates win. Lines that are not assignments are ignored.
 */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const rest = (match[2] ?? "").trim();
    out[key] = parseValue(rest);
  }
  return out;
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

function parseValue(rest: string): string {
  const quote = rest[0];
  if (quote === '"' || quote === "'") {
    const end = quote === '"' ? findClosingDouble(rest) : rest.indexOf("'", 1);
    if (end > 0) {
      const inner = rest.slice(1, end);
      return quote === '"' ? inner.replace(/\\([nrt"\\])/g, (_, c: string) => ESCAPES[c]!) : inner;
    }
  }
  const hash = rest.search(/\s#/);
  return (hash >= 0 ? rest.slice(0, hash) : rest).trim();
}

function findClosingDouble(rest: string): number {
  for (let i = 1; i < rest.length; i++) {
    if (rest[i] === "\\") i++;
    else if (rest[i] === '"') return i;
  }
  return -1;
}

export interface FindEnvOptions {
  /** Directories to start walking up from, in priority order. */
  startDirs: string[];
  exists?: (path: string) => boolean;
}

/** The workspace root: the nearest directory at or above `start` that holds `pnpm-workspace.yaml`. */
export function findWorkspaceRoot(
  start: string,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (exists(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Locate the `.env` of the workspace: find the workspace root (the directory holding
 * `pnpm-workspace.yaml`) by walking up from each start dir, and return `<root>/.env` if it exists.
 * Nothing else is ever read: a `.env` in an intermediate directory, in a start dir that is not
 * the root, or above the root is ignored, and a start dir outside any workspace yields nothing.
 * Callers pass the CLI's own location (inside the repo), never the current directory, so running
 * the CLI from another project cannot pick up that project's secrets.
 */
export function findEnvFile({
  startDirs,
  exists = existsSync,
}: FindEnvOptions): string | undefined {
  for (const start of startDirs) {
    const root = findWorkspaceRoot(start, exists);
    if (!root) continue;
    const candidate = join(root, ".env");
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Merge `.env` values under real environment variables (the real environment always wins).
 * Returns a new object; `process.env` is not mutated.
 */
export function loadEnv(
  base: Record<string, string | undefined>,
  options: {
    startDirs: string[];
    read?: (path: string) => string;
    exists?: (p: string) => boolean;
  },
): Record<string, string | undefined> {
  const file = findEnvFile({
    startDirs: options.startDirs,
    ...(options.exists ? { exists: options.exists } : {}),
  });
  if (!file) return { ...base };
  const read = options.read ?? ((p: string) => readFileSync(p, "utf8"));
  return { ...parseDotEnv(read(file)), ...stripEmpty(base) };
}

/** An exported-but-empty variable should not mask a value from `.env`. */
function stripEmpty(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
}
