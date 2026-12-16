import { afterEach, describe, expect, it } from "vite-plus/test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findEnvFile, findWorkspaceRoot, loadEnv, parseDotEnv } from "./env.ts";

describe("parseDotEnv", () => {
  it("parses assignments, comments, export, quotes and CRLF", () => {
    const text = [
      "﻿# comment",
      "",
      "OPS_BASE_URL=https://aurelia-ops.example.workers.dev",
      "export CF_ACCESS_CLIENT_ID = abc.access  ",
      'CF_ACCESS_CLIENT_SECRET="se cret#1"',
      "SINGLE='a\\nb'",
      'DOUBLE="a\\nb"',
      "TRAILING=value # note",
      "HASH=a#b",
      "EMPTY=",
      "not an assignment",
      "9BAD=1",
    ].join("\r\n");
    expect(parseDotEnv(text)).toEqual({
      OPS_BASE_URL: "https://aurelia-ops.example.workers.dev",
      CF_ACCESS_CLIENT_ID: "abc.access",
      CF_ACCESS_CLIENT_SECRET: "se cret#1",
      SINGLE: "a\\nb",
      DOUBLE: "a\nb",
      TRAILING: "value",
      HASH: "a#b",
      EMPTY: "",
    });
  });

  it("lets later duplicates win", () => {
    expect(parseDotEnv("A=1\nA=2")).toEqual({ A: "2" });
  });
});

describe("findEnvFile / loadEnv", () => {
  const files = new Set(["/repo/.env", "/repo/pnpm-workspace.yaml"]);
  const exists = (p: string) => files.has(p);

  it("walks up to the workspace root", () => {
    expect(findEnvFile({ startDirs: ["/repo/packages/cli"], exists })).toBe("/repo/.env");
  });

  it("ignores a .env in an intermediate directory: only the root's counts", () => {
    const nested = new Set(["/repo/packages/cli/.env", "/repo/.env", "/repo/pnpm-workspace.yaml"]);
    expect(findEnvFile({ startDirs: ["/repo/packages/cli"], exists: (p) => nested.has(p) })).toBe(
      "/repo/.env",
    );
    const onlyNested = new Set(["/repo/packages/cli/.env", "/repo/pnpm-workspace.yaml"]);
    expect(
      findEnvFile({ startDirs: ["/repo/packages/cli"], exists: (p) => onlyNested.has(p) }),
    ).toBeUndefined();
  });

  it("never loads from a directory outside the repo, even if it has a .env", () => {
    const outside = new Set([
      "/elsewhere/project/.env",
      "/elsewhere/.env",
      "/repo/.env",
      "/repo/pnpm-workspace.yaml",
    ]);
    expect(
      findEnvFile({ startDirs: ["/elsewhere/project/src"], exists: (p) => outside.has(p) }),
    ).toBeUndefined();
  });

  it("does not look above the workspace root", () => {
    const only = new Set(["/.env", "/repo/pnpm-workspace.yaml"]);
    expect(
      findEnvFile({ startDirs: ["/repo/packages/cli"], exists: (p) => only.has(p) }),
    ).toBeUndefined();
  });

  it("real environment variables win over the file, empty ones do not", () => {
    const env = loadEnv(
      { OPS_BASE_URL: "http://override", CF_ACCESS_CLIENT_ID: "" },
      {
        startDirs: ["/repo"],
        exists,
        read: () => "OPS_BASE_URL=http://file\nCF_ACCESS_CLIENT_ID=from-file\nX=1",
      },
    );
    expect(env).toMatchObject({
      OPS_BASE_URL: "http://override",
      CF_ACCESS_CLIENT_ID: "from-file",
      X: "1",
    });
  });

  it("returns the base env when there is no file", () => {
    expect(loadEnv({ A: "1" }, { startDirs: ["/nowhere"], exists: () => false })).toEqual({
      A: "1",
    });
  });
});

describe("on a real directory tree", () => {
  const dirs: string[] = [];
  const tmp = (): string => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aurelia-env-")));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("finds the root .env from deep inside the repo and ignores a stray cwd .env", () => {
    const base = tmp();
    const repo = join(base, "repo");
    const deep = join(repo, "packages", "cli", "src");
    const other = join(base, "other-project");
    for (const d of [deep, other]) mkdirSync(d, { recursive: true });
    writeFileSync(join(repo, "pnpm-workspace.yaml"), "packages: []\n");
    writeFileSync(join(repo, ".env"), "OPS_BASE_URL=http://repo\n");
    writeFileSync(join(other, ".env"), "OPS_BASE_URL=http://other\n");
    expect(findWorkspaceRoot(deep)).toBe(repo);
    expect(findEnvFile({ startDirs: [deep] })).toBe(join(repo, ".env"));
    // A cwd outside the repo contributes nothing.
    expect(findEnvFile({ startDirs: [other] })).toBeUndefined();
    expect(loadEnv({}, { startDirs: [other] })).toEqual({});
    expect(loadEnv({}, { startDirs: [deep] })).toEqual({ OPS_BASE_URL: "http://repo" });
  });

  it("a workspace without a root .env loads nothing, whatever lies above it", () => {
    const base = tmp();
    const repo = join(base, "repo");
    mkdirSync(join(repo, "packages"), { recursive: true });
    writeFileSync(join(repo, "pnpm-workspace.yaml"), "packages: []\n");
    writeFileSync(join(base, ".env"), "OPS_BASE_URL=http://above\n");
    expect(findEnvFile({ startDirs: [join(repo, "packages")] })).toBeUndefined();
  });
});
