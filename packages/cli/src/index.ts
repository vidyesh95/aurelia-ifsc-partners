#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { runMain } from "citty";
import { buildCli } from "./cli.ts";
import { loadEnv } from "./env.ts";
import type { Deps } from "./runtime.ts";

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

const deps: Deps = {
  // Anchored to this file (inside the repo), not the cwd: `.env` is only ever read from the
  // workspace root, so running from another directory or project never loads its secrets.
  env: loadEnv(process.env, { startDirs: [import.meta.dirname] }),
  fetch,
  stdout: (text) => console.log(text),
  stderr: (text) => console.error(text),
  stdinIsTTY: Boolean(process.stdin.isTTY),
  confirm,
  readFile: (path) => readFile(path, "utf8"),
  setExitCode: (code) => {
    process.exitCode = code;
  },
  now: () => new Date(),
};

await runMain(buildCli(deps));
