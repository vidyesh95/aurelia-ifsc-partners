import { describe, expect, it } from "vite-plus/test";
import { runCommand } from "citty";
import { buildCli } from "./cli.ts";
import { describeError, ApiError, ConfigError, ValidationError, CliError } from "./errors.ts";
import { makeHarness, type Harness } from "./testing.ts";

async function run(h: Harness, ...argv: string[]): Promise<void> {
  await runCommand(buildCli(h.deps), { rawArgs: argv });
}

describe("describeError", () => {
  it("maps errors to exit codes", () => {
    expect(describeError(new ValidationError("bad")).exitCode).toBe(1);
    expect(describeError(new ConfigError("cfg")).exitCode).toBe(2);
    expect(describeError(new ApiError(400, "bad")).exitCode).toBe(1);
    expect(describeError(new ApiError(404, "gone")).exitCode).toBe(1);
    expect(describeError(new ApiError(409, "dup")).exitCode).toBe(1);
    expect(describeError(new ApiError(401, "no")).exitCode).toBe(2);
    expect(describeError(new ApiError(403, "no")).exitCode).toBe(2);
    expect(describeError(new RangeError("Invalid rupee amount")).exitCode).toBe(1);
    expect(describeError(new Error("boom")).exitCode).toBe(1);
    expect(describeError(new CliError("x", { exitCode: 2 })).exitCode).toBe(2);
  });

  it("prints field errors and an auth hint", () => {
    const text = describeError(new ApiError(403, "forbidden")).text;
    expect(text).toContain("forbidden (HTTP 403)");
    expect(text).toMatch(/service token/i);
    const fields = describeError(new ApiError(400, "invalid", { memo: ["required", "too short"] }));
    expect(fields.text).toContain("memo: required; too short");
    expect(fields.json).toEqual({
      error: "invalid",
      status: 400,
      fieldErrors: { memo: ["required", "too short"] },
    });
  });
});

describe("ops add expense", () => {
  const ok = () => ({ status: 201, body: { entryId: "e1", created: true } });

  it("posts the mapped body", async () => {
    const h = makeHarness(ok);
    await run(
      h,
      "add",
      "expense",
      "--amount",
      "11800",
      "--category",
      "software",
      "--memo",
      "Figma",
      "--gst",
      "18",
      "--paid-by",
      "a@b.co",
      "--no-itc",
      "--date",
      "2026-12-01",
      "--ref",
      "r1",
    );
    expect(h.exitCode()).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toBe("http://localhost:5173/api/entries/expense");
    expect(JSON.parse(h.calls[0]!.body!)).toEqual({
      date: "2026-12-01",
      amountRupees: "11800.00",
      gstRateBp: 1800,
      amountIncludesGst: true,
      memo: "Figma",
      externalRef: "r1",
      expenseAccount: "5100",
      paidBy: "a@b.co",
      claimInputCredit: false,
    });
    expect(h.out.join("\n")).toContain("Entry: e1");
  });

  it("--json prints only the raw response", async () => {
    const h = makeHarness(ok);
    await run(h, "add", "expense", "--amount", "10", "--category", "5900", "--memo", "m", "--json");
    expect(JSON.parse(h.out.join("\n"))).toEqual({ entryId: "e1", created: true });
  });

  it("reports duplicates (created: false)", async () => {
    const h = makeHarness(() => ({ status: 200, body: { entryId: "e1", created: false } }));
    await run(
      h,
      "add",
      "expense",
      "--amount",
      "10",
      "--category",
      "bank",
      "--memo",
      "m",
      "--ref",
      "r",
    );
    expect(h.out.join("\n")).toContain("Already recorded");
    expect(h.exitCode()).toBe(0);
  });

  it("fails locally (exit 1, no request) on invalid input", async () => {
    for (const bad of [
      ["--amount", "12.345", "--category", "software"],
      ["--amount", "10", "--category", "nope"],
      ["--amount", "10", "--category", "software", "--gst", "12"],
    ]) {
      const h = makeHarness(ok);
      await run(h, "add", "expense", ...bad, "--memo", "m");
      expect(h.exitCode()).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.err.join("\n")).toMatch(/^Error:/);
    }
  });

  it("maps API validation errors to exit 1 and prints field errors", async () => {
    const h = makeHarness(() => ({
      status: 400,
      body: { error: "Invalid", fieldErrors: { paidBy: "unknown member" } },
    }));
    await run(h, "add", "expense", "--amount", "10", "--category", "software", "--memo", "m");
    expect(h.exitCode()).toBe(1);
    expect(h.err.join("\n")).toContain("paidBy: unknown member");
  });

  it("maps 403 to exit 2 with a hint, and JSON errors to stderr", async () => {
    const h = makeHarness(() => ({ status: 403, body: { error: "forbidden" } }));
    await run(h, "whoami", "--json");
    expect(h.exitCode()).toBe(2);
    expect(h.out).toEqual([]);
    expect(JSON.parse(h.err.join("\n"))).toMatchObject({ error: "forbidden", status: 403 });
  });
});

describe.each([
  ["capital", "/api/entries/capital"],
  ["drawing", "/api/entries/drawing"],
] as const)("ops add %s", (kind, path) => {
  const ok = () => ({ status: 201, body: { entryId: "e9", created: true } });

  it("posts the member, amount and optional fields", async () => {
    const h = makeHarness(ok);
    await run(
      h,
      "add",
      kind,
      "--member",
      "  Asha@Example.COM ",
      "--amount",
      "50000",
      "--memo",
      "Seed money",
      "--date",
      "2026-12-01",
      "--ref",
      "bank-123",
    );
    expect(h.exitCode()).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      method: "POST",
      url: `http://localhost:5173${path}`,
    });
    expect(JSON.parse(h.calls[0]!.body!)).toEqual({
      date: "2026-12-01",
      memberEmail: "asha@example.com",
      amountRupees: "50000.00",
      memo: "Seed money",
      externalRef: "bank-123",
    });
    const text = h.out.join("\n");
    expect(text).toContain(`Recorded ${kind}:`);
    expect(text).toContain("asha@example.com");
    expect(text).toContain("Entry: e9");
  });

  it("defaults the date to today IST and omits empty memo and ref", async () => {
    const h = makeHarness(ok);
    await run(h, "add", kind, "--member", "a@b.co", "--amount", "1180.5");
    expect(h.exitCode()).toBe(0);
    expect(JSON.parse(h.calls[0]!.body!)).toEqual({
      date: "2026-12-16",
      memberEmail: "a@b.co",
      amountRupees: "1180.50",
    });
  });

  it("says so when the ref was already recorded (HTTP 200, created: false)", async () => {
    const h = makeHarness(() => ({ status: 200, body: { entryId: "e1", created: false } }));
    await run(h, "add", kind, "--member", "a@b.co", "--amount", "10", "--ref", "r");
    expect(h.exitCode()).toBe(0);
    expect(h.out.join("\n")).toContain("Already recorded");
    expect(h.out.join("\n")).toContain("Entry: e1");
  });

  it("prints raw JSON with --json", async () => {
    const h = makeHarness(ok);
    await run(h, "add", kind, "--member", "a@b.co", "--amount", "10", "--json");
    expect(JSON.parse(h.out.join(""))).toEqual({ entryId: "e9", created: true });
  });

  it("rejects bad input before any request is made", async () => {
    for (const argv of [
      ["--member", "not-an-email", "--amount", "10"],
      ["--member", "a@b.co", "--amount", "0"],
      ["--member", "a@b.co", "--amount", "abc"],
      ["--member", "a@b.co", "--amount", "10", "--date", "2026-13-40"],
    ]) {
      const h = makeHarness(ok);
      await run(h, "add", kind, ...argv);
      expect(h.exitCode()).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.err.join("\n")).not.toBe("");
    }
  });

  it("reports server errors with the field and a non-zero exit", async () => {
    const h = makeHarness(() => ({
      status: 404,
      body: { error: "No member with that email", fieldErrors: { memberEmail: ["unknown"] } },
    }));
    await run(h, "add", kind, "--member", "ghost@b.co", "--amount", "10");
    expect(h.exitCode()).toBe(1);
    expect(h.err.join("\n")).toContain("No member with that email");
  });
});

describe("ops add income", () => {
  it("posts revenueAccount and productId", async () => {
    const h = makeHarness(() => ({ status: 201, body: { entryId: "e2", created: true } }));
    await run(
      h,
      "add",
      "income",
      "--amount",
      "999",
      "--category",
      "subscriptions",
      "--memo",
      "Plan",
      "--product",
      "p1",
      "--excl",
      "--gst",
      "18",
      "--inter",
    );
    expect(JSON.parse(h.calls[0]!.body!)).toMatchObject({
      revenueAccount: "4000",
      productId: "p1",
      amountIncludesGst: false,
      gstRateBp: 1800,
      supply: "inter",
    });
  });
});

describe("ops log-work", () => {
  it("converts hours to minutes", async () => {
    const h = makeHarness(() => ({ status: 201, body: { id: "w1" } }));
    await run(h, "log-work", "--hours", "1.5", "--note", "Edit", "--task", "t1");
    expect(JSON.parse(h.calls[0]!.body!)).toMatchObject({
      minutes: 90,
      taskId: "t1",
      note: "Edit",
    });
    expect(h.exitCode()).toBe(0);
  });
  it("rejects both or neither of hours/minutes", async () => {
    const h = makeHarness(() => ({ body: {} }));
    await run(h, "log-work", "--hours", "1", "--minutes", "60", "--note", "x");
    expect(h.exitCode()).toBe(1);
    expect(h.calls).toHaveLength(0);
  });
});

describe("ops tasks / report / whoami", () => {
  it("builds task queries from --all and --everyone", async () => {
    const h = makeHarness(() => ({ body: [] }));
    await run(h, "tasks");
    await run(h, "tasks", "--all", "--everyone");
    expect(h.calls[0]!.url).toBe("http://localhost:5173/api/tasks?status=open&assignee=me");
    expect(h.calls[1]!.url).toBe("http://localhost:5173/api/tasks?status=all&assignee=all");
  });

  it("defaults pnl to the current IST financial year", async () => {
    const h = makeHarness(() => ({
      body: {
        fy: "2026-27",
        months: [],
        totals: { income: 0, expenses: 0, net: 0, marginBp: null },
        byAccount: [],
      },
    }));
    await run(h, "report", "pnl");
    expect(h.calls[0]!.url).toContain("fy=2026-27");
    await run(h, "report", "pnl", "--fy", "2025-26");
    expect(h.calls[1]!.url).toContain("fy=2025-26");
    await run(h, "report", "pnl", "--fy", "26");
    expect(h.exitCode()).toBe(1);
  });

  it("honours --base-url and OPS_BASE_URL, sending the token headers", async () => {
    const env = {
      OPS_BASE_URL: "https://ops.example",
      CF_ACCESS_CLIENT_ID: "id",
      CF_ACCESS_CLIENT_SECRET: "sec",
    };
    const h = makeHarness(
      () => ({ body: { id: "1", name: "A", email: "a@b.co", role: "founder" } }),
      { env },
    );
    await run(h, "whoami");
    expect(h.calls[0]!.url).toBe("https://ops.example/api/me");
    expect(h.calls[0]!.headers["CF-Access-Client-Id"]).toBe("id");
    await run(h, "whoami", "--base-url", "http://localhost:9999");
    expect(h.calls[1]!.url).toBe("http://localhost:9999/api/me");
    expect(h.out.join("\n")).toContain("A <a@b.co>");
  });

  it("exits 2 for an unreachable server", async () => {
    const h = makeHarness(() => ({}), {
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await run(h, "whoami");
    expect(h.exitCode()).toBe(2);
    expect(h.err.join("\n")).toContain("Could not reach");
  });
});

describe("ops import razorpay", () => {
  const CSV = "id,amount\npay_1,100\npay_2,200\n";
  const responder = (call: { url: string }) =>
    call.url.includes("dryRun=1")
      ? { body: { rows: 2, toCreate: 2, duplicates: 0, created: 0 } }
      : { body: { rows: 2, toCreate: 0, duplicates: 0, created: 2 } };
  const readFile = async () => CSV;

  it("dry-runs only when not confirmed and stdin is not a TTY", async () => {
    const h = makeHarness(responder, { readFile });
    await run(h, "import", "razorpay", "f.csv");
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toContain("/api/imports/razorpay?dryRun=1");
    expect(h.calls[0]!.headers["content-type"]).toBe("text/csv");
    expect(h.calls[0]!.body).toBe(CSV);
    expect(h.out.join("\n")).toContain("Re-run with --yes");
    expect(h.exitCode()).toBe(0);
  });

  it("posts after a dry run with --yes", async () => {
    const h = makeHarness(responder, { readFile });
    await run(h, "import", "razorpay", "f.csv", "--yes");
    expect(h.calls.map((c) => c.url)).toEqual([
      "http://localhost:5173/api/imports/razorpay?dryRun=1",
      "http://localhost:5173/api/imports/razorpay?offset=0",
    ]);
    expect(h.out.join("\n")).toContain("Created:           2");
  });

  it("follows `next` until the server has committed every slice", async () => {
    const h = makeHarness(
      (call) => {
        if (call.url.includes("dryRun=1")) {
          return { body: { rows: 14, toCreate: 14, duplicates: 0, created: 0 } };
        }
        const offset = Number(new URL(call.url).searchParams.get("offset"));
        const next = offset + 6 < 14 ? offset + 6 : null;
        return { body: { rows: 14, created: Math.min(6, 14 - offset), next } };
      },
      { readFile },
    );
    await run(h, "import", "razorpay", "f.csv", "--yes");
    expect(h.calls.map((c) => new URL(c.url).search)).toEqual([
      "?dryRun=1",
      "?offset=0",
      "?offset=6",
      "?offset=12",
    ]);
    for (const c of h.calls) expect(c.headers["content-type"]).toBe("text/csv");
    expect(h.out.join("\n")).toContain("Created:           14");
    expect(h.exitCode()).toBe(0);
  });

  it("asks interactively on a TTY", async () => {
    const asked: string[] = [];
    const yes = makeHarness(responder, {
      readFile,
      stdinIsTTY: true,
      confirm: async (q) => (asked.push(q), true),
    });
    await run(yes, "import", "razorpay", "f.csv");
    expect(yes.calls).toHaveLength(2);
    expect(asked[0]).toContain("Import 2 new rows");

    const no = makeHarness(responder, { readFile, stdinIsTTY: true, confirm: async () => false });
    await run(no, "import", "razorpay", "f.csv");
    expect(no.calls).toHaveLength(1);
    expect(no.out.join("\n")).toContain("Aborted");
  });

  it("does not post when there is nothing to create", async () => {
    const h = makeHarness(() => ({ body: { rows: 2, toCreate: 0, duplicates: 2, created: 0 } }), {
      readFile,
    });
    await run(h, "import", "razorpay", "f.csv", "--yes");
    expect(h.calls).toHaveLength(1);
    expect(h.out.join("\n")).toContain("Nothing new to import");
  });

  it("--json without --yes prints just the dry-run result", async () => {
    const h = makeHarness(responder, { readFile, stdinIsTTY: true });
    await run(h, "import", "razorpay", "f.csv", "--json");
    expect(h.calls).toHaveLength(1);
    expect(JSON.parse(h.out.join("\n"))).toMatchObject({ toCreate: 2 });
  });

  it("fails clearly on unreadable or empty files", async () => {
    const missing = makeHarness(responder);
    await run(missing, "import", "razorpay", "nope.csv");
    expect(missing.exitCode()).toBe(1);
    expect(missing.err.join("\n")).toContain("Cannot read nope.csv");

    const empty = makeHarness(responder, { readFile: async () => "id,amount\n" });
    await run(empty, "import", "razorpay", "f.csv");
    expect(empty.exitCode()).toBe(1);
    expect(empty.calls).toHaveLength(0);
  });
});

describe("ops add idea / insight", () => {
  const idea = [
    "add",
    "idea",
    "--title",
    "Raise price",
    "--description",
    "Why",
    "--category",
    "revenue",
    "--impact",
    "8",
    "--confidence",
    "6",
    "--ease",
    "4",
  ];

  it("posts the idea", async () => {
    const h = makeHarness(() => ({ status: 201, body: { id: "i1" } }));
    await run(h, ...idea, "--expected-monthly", "25000", "--source", "ai");
    expect(h.calls[0]!.url).toBe("http://localhost:5173/api/ideas");
    expect(JSON.parse(h.calls[0]!.body!)).toEqual({
      title: "Raise price",
      description: "Why",
      category: "revenue",
      impact: 8,
      confidence: 6,
      ease: 4,
      expectedMonthlyRupees: "25000.00",
      source: "ai",
    });
    expect(h.out.join("\n")).toContain("Idea: i1");
  });

  it("rejects out-of-range scores without a request", async () => {
    const h = makeHarness(() => ({ status: 201, body: { id: "i1" } }));
    await run(h, ...idea.slice(0, -1), "11");
    expect(h.exitCode()).toBe(1);
    expect(h.calls).toHaveLength(0);
    expect(h.err.join("\n")).toContain("--ease");
  });

  it("posts the insight with a default severity", async () => {
    const h = makeHarness(() => ({ status: 201, body: { created: 1 } }));
    await run(h, "add", "insight", "--title", "Churn up", "--body", "Details");
    expect(h.out.join("\n")).toContain("Recorded info insight");
    expect(h.calls[0]!.url).toBe("http://localhost:5173/api/insights");
    expect(JSON.parse(h.calls[0]!.body!)).toEqual({
      title: "Churn up",
      body: "Details",
      severity: "info",
    });
    await run(h, "add", "insight", "--title", "t", "--body", "b", "--severity", "urgent");
    expect(h.exitCode()).toBe(1);
    expect(h.calls).toHaveLength(1);
  });
});

describe("ops add insight (duplicate)", () => {
  it("says it already exists when the API reports created: 0", async () => {
    const h = makeHarness(() => ({ status: 200, body: { created: 0 } }));
    await run(h, "add", "insight", "--title", "Churn up", "--body", "Details");
    expect(h.out.join("\n")).toContain("already exists");
    expect(h.exitCode()).toBe(0);
  });
});

describe("ops report digest", () => {
  const response = {
    asOf: "2026-12-16",
    payload: {
      kpis: { revenueMtd: 500_000, runwayMonths: 12, costGrowthByGroupMoM: [] },
      monthlyNet: [{ month: "2026-11", netPaise: -150_000 }],
      openIdeas: [],
      contentStats: { videos: 12, avgViewsPerVideo: 1500.5 },
    },
  };

  it("--json prints the raw response", async () => {
    const h = makeHarness(() => ({ body: response }));
    await run(h, "report", "digest", "--json");
    expect(h.calls[0]!.url).toBe("http://localhost:5173/api/reports/digest");
    expect(JSON.parse(h.out.join("\n"))).toEqual(response);
  });

  it("prints a readable summary otherwise", async () => {
    const h = makeHarness(() => ({ body: response }));
    await run(h, "report", "digest");
    const text = h.out.join("\n");
    expect(text).toContain("Business digest as of 2026-12-16");
    expect(text).toContain("Revenue (this month): ₹5,000.00");
    expect(text).toContain("12.0 months");
    expect(text).toMatch(/Net paise\s*\n.*-₹1,500\.00/s);
    expect(text).toContain("Open ideas: none");
    expect(text).toContain("Videos: 12");
    expect(text).not.toContain("{");
  });
});
