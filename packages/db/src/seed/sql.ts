/** Tiny SQL literal helpers for generating seed scripts (no bound parameters in `cf d1 raw`). */

export function sqlStr(value: string | null | undefined): string {
  if (value === null || value === undefined) return "NULL";
  return `'${value.replaceAll("'", "''")}'`;
}

export function sqlNum(value: number | null | undefined): string {
  if (value === null || value === undefined) return "NULL";
  if (!Number.isFinite(value)) throw new RangeError(`cannot encode ${String(value)} in SQL`);
  return String(value);
}

export function sqlBool(value: boolean): string {
  return value ? "1" : "0";
}

export function sqlJson(value: unknown): string {
  return sqlStr(JSON.stringify(value));
}

/** `INSERT [OR IGNORE] INTO table (cols) VALUES (...);` from a plain object. */
export function insertSql(
  table: string,
  row: Record<string, string | number | boolean | null | undefined>,
  opts: { orIgnore?: boolean } = {},
): string {
  const cols = Object.keys(row);
  const vals = cols.map((c) => {
    const v = row[c];
    if (typeof v === "boolean") return sqlBool(v);
    if (typeof v === "number") return sqlNum(v);
    return sqlStr(v);
  });
  return `INSERT ${opts.orIgnore ? "OR IGNORE " : ""}INTO ${table} (${cols.join(", ")}) VALUES (${vals.join(", ")});`;
}

/**
 * Split a SQL script into single statements (without the trailing `;`). Understands `'...'`
 * strings (with `''` escapes) and drops `--` comment lines, which is all our generators emit.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inString = false;
  const lines = script.split("\n");
  for (const line of lines) {
    if (!inString && line.trimStart().startsWith("--")) continue;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === "'") inString = !inString; // '' toggles twice, which keeps the state right
      if (ch === ";" && !inString) {
        if (current.trim()) statements.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    current += "\n";
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function byteLength(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Group statements into scripts of at most `maxBytes` (D1 rejects statements over 100 KB). */
export function chunkStatements(statements: readonly string[], maxBytes = 60_000): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const s of statements) {
    const bytes = byteLength(s) + 2;
    if (bytes > maxBytes)
      throw new RangeError(`a single statement is ${bytes} bytes (max ${maxBytes})`);
    if (size + bytes > maxBytes && current.length > 0) {
      chunks.push(current.join(";\n") + ";");
      current = [];
      size = 0;
    }
    current.push(s);
    size += bytes;
  }
  if (current.length > 0) chunks.push(current.join(";\n") + ";");
  return chunks;
}
