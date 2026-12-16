import { createTestDb, type TestD1 } from "@aurelia/db/testing";
import { createIdea, demoSeedSql, listIdeas, listInsights, type Db } from "@aurelia/db";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  MAX_AI_IDEAS,
  MAX_AI_INSIGHTS,
  extractDigestJson,
  isoWeekLabel,
  parseDigest,
  runAiDigest,
  slugify,
  violatesSebiGuard,
  type AiDigestOptions,
  type AiLike,
} from "./ai-digest.ts";

const AS_OF = "2026-12-15"; // ISO week 2026-W51
const PRIMARY = "@cf/openai/gpt-oss-120b";
const FALLBACK = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_ID = `google-ai-studio/${GEMINI_MODEL}`;
const SECRET_KEY = "AIza-test-key-should-never-leak";

let db: Db;
let d1: TestD1;

beforeEach(async () => {
  ({ db, d1 } = await createTestDb());
  await d1.exec(demoSeedSql(AS_OF));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

const digest = {
  insights: [
    { title: "Courses carry the revenue", body: "Most income is from courses.", severity: "info" },
    { title: "Software costs are creeping up", body: "Review subscriptions.", severity: "warn" },
  ],
  ideas: [
    {
      title: "Bundle two courses at a discount",
      description: "Offer a bundle on the course page.",
      category: "revenue",
      impact: 7,
      confidence: 6,
      ease: 8,
      expectedMonthlyRupees: 4500.5,
    },
    {
      title: "Cancel unused software seats",
      description: "Audit seats.",
      category: "cost",
      impact: 4,
      confidence: 9,
      ease: 9,
    },
  ],
};

// The shapes the different providers return --------------------------------------------------
const toolCall = (obj: unknown) => ({
  choices: [
    {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "submit_digest", arguments: JSON.stringify(obj) },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
});
const responsesCall = (obj: unknown) => ({
  object: "response",
  output: [
    { type: "reasoning", summary: [] },
    { type: "function_call", name: "submit_digest", arguments: JSON.stringify(obj) },
  ],
});
const chatText = (text: string) => ({
  choices: [{ message: { role: "assistant", content: text } }],
});
const llama = (obj: unknown) => ({ response: obj });
const geminiResponse = (obj: unknown, status = 200) =>
  new Response(
    status === 200
      ? JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] })
      : JSON.stringify({ error: { code: status, message: "boom", status: "RESOURCE_EXHAUSTED" } }),
    { status },
  );

type RunCall = {
  model: string;
  inputs: Record<string, unknown>;
  options?: Record<string, unknown>;
};
function mockAi(
  handler: (model: string, inputs: Record<string, unknown>) => unknown | Promise<unknown>,
) {
  const calls: RunCall[] = [];
  const ai: AiLike = {
    async run(model, inputs, options) {
      calls.push({ model, inputs, ...(options ? { options } : {}) });
      return handler(model, inputs);
    },
  };
  return { ai, calls };
}

const base: Omit<AiDigestOptions, "gemini"> = {
  actorId: null,
  model: PRIMARY,
  fallbackModel: FALLBACK,
  gatewayId: "aurelia",
  asOf: AS_OF,
};

describe("Workers AI response shapes", () => {
  it("saves a forced tool call (chat-completions shape) from gpt-oss", async () => {
    const { ai, calls } = mockAi(() => toolCall(digest));
    const r = await runAiDigest(db, ai, base);
    expect(r).toEqual({ insights: 2, ideas: 2, model: PRIMARY });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.model).toBe(PRIMARY);
    expect(call.inputs).toMatchObject({
      tool_choice: { type: "function", function: { name: "submit_digest" } },
      reasoning_effort: "medium",
    });
    expect(call.inputs).not.toHaveProperty("response_format");
    expect(call.options).toMatchObject({ gateway: { id: "aurelia" } });

    const insights = (await listInsights(db, { status: "open", limit: 100 })).filter(
      (i) => i.source === "ai",
    );
    expect(insights.map((i) => i.dedupeKey).sort()).toEqual([
      "ai:2026-W51:courses-carry-the-revenue",
      "ai:2026-W51:software-costs-are-creeping-up",
    ]);
    const ideas = (await listIdeas(db, { limit: 100 })).filter(
      (i) => i.source === "ai" && !i.id.startsWith("demo_"),
    );
    expect(ideas).toHaveLength(2);
    const bundle = ideas.find((i) => i.title.startsWith("Bundle"))!;
    expect(bundle).toMatchObject({
      status: "suggested",
      category: "revenue",
      impact: 7,
      confidence: 6,
      ease: 8,
      expectedValuePaise: 450_050,
      score: 7 * 6 * 8,
    });
    expect(ideas.find((i) => i.title.startsWith("Cancel"))!.expectedValuePaise).toBeNull();
  });

  it("accepts the Responses-API function_call shape", async () => {
    const { ai } = mockAi(() => responsesCall(digest));
    expect(await runAiDigest(db, ai, base)).toEqual({ insights: 2, ideas: 2, model: PRIMARY });
  });

  it("accepts plain JSON text, even in code fences with prose around it", async () => {
    const text =
      "Sure! Here it is:\n```json\n" + JSON.stringify(digest) + "\n```\nHope that helps.";
    const { ai } = mockAi(() => chatText(text));
    expect(await runAiDigest(db, ai, base)).toEqual({ insights: 2, ideas: 2, model: PRIMARY });
  });

  it("sends Llama JSON mode (response_format json_schema) when the model is Llama", async () => {
    const { ai, calls } = mockAi(() => llama(digest));
    const r = await runAiDigest(db, ai, { ...base, model: FALLBACK, fallbackModel: undefined });
    expect(r).toEqual({ insights: 2, ideas: 2, model: FALLBACK });
    expect(calls[0]!.inputs).toMatchObject({ response_format: { type: "json_schema" } });
    expect(calls[0]!.inputs).not.toHaveProperty("tools");
  });

  it("falls back to Llama when the primary call errors, and records the model used", async () => {
    const { ai, calls } = mockAi((model) => {
      if (model === PRIMARY) throw new Error("model overloaded");
      return llama(digest);
    });
    const r = await runAiDigest(db, ai, base);
    expect(r).toEqual({ insights: 2, ideas: 2, model: FALLBACK });
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, FALLBACK]);
  });

  it("falls back when the primary returns junk or nothing usable", async () => {
    for (const junk of [
      "total nonsense",
      { response: "" },
      toolCall({ insights: [], ideas: [] }),
    ]) {
      ({ db, d1 } = await createTestDb());
      await d1.exec(demoSeedSql(AS_OF));
      const { ai, calls } = mockAi((model) => (model === PRIMARY ? junk : llama(digest)));
      const r = await runAiDigest(db, ai, base);
      expect(r.model).toBe(FALLBACK);
      expect(r.insights + r.ideas).toBe(4);
      expect(calls).toHaveLength(2);
    }
  });

  it("returns zero counts without throwing when every model fails or returns junk", async () => {
    const throwing = mockAi(() => {
      throw new Error("down");
    });
    expect(await runAiDigest(db, throwing.ai, base)).toEqual({
      insights: 0,
      ideas: 0,
      model: PRIMARY,
    });
    const junk = mockAi(() => chatText("not json at all"));
    expect(await runAiDigest(db, junk.ai, base)).toEqual({ insights: 0, ideas: 0, model: PRIMARY });
    expect(
      (await listIdeas(db, { limit: 100 })).filter(
        (i) => i.source === "ai" && !i.id.startsWith("demo_"),
      ),
    ).toHaveLength(0);
  });
});

describe("Gemini (primary when a key is set)", () => {
  const gemini = (
    send: ReturnType<typeof vi.fn>,
    apiKey: string | undefined | null = SECRET_KEY,
  ) => ({
    apiKey: apiKey ?? undefined,
    model: GEMINI_MODEL,
    send: send as never,
  });

  it("uses Gemini first with JSON-schema structured output, and never touches Workers AI", async () => {
    const send = vi.fn(async (_req: unknown) => geminiResponse(digest));
    const { ai, calls } = mockAi(() => {
      throw new Error("should not be called");
    });
    const r = await runAiDigest(db, ai, { ...base, gemini: gemini(send) });
    expect(r).toEqual({ insights: 2, ideas: 2, model: GEMINI_ID });
    expect(calls).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(1);
    const req = send.mock.calls[0]![0] as { model: string; apiKey: string; body: any };
    expect(req.model).toBe(GEMINI_MODEL);
    expect(req.apiKey).toBe(SECRET_KEY);
    expect(req.body.generationConfig).toMatchObject({
      responseMimeType: "application/json",
      maxOutputTokens: 1500,
      thinkingConfig: { thinkingLevel: "LOW" },
    });
    expect(req.body.generationConfig.responseJsonSchema.required).toEqual(["insights", "ideas"]);
  });

  it("falls back to gpt-oss on a 429 and keeps the key out of logs", async () => {
    const send = vi.fn(async (_req: unknown) => geminiResponse({}, 429));
    const { ai, calls } = mockAi(() => toolCall(digest));
    const r = await runAiDigest(db, ai, { ...base, gemini: gemini(send) });
    expect(r).toEqual({ insights: 2, ideas: 2, model: PRIMARY });
    expect(calls.map((c) => c.model)).toEqual([PRIMARY]);
    const logged = JSON.stringify([
      vi.mocked(console.error).mock.calls,
      vi.mocked(console.warn).mock.calls,
    ]);
    expect(logged).toContain("HTTP 429");
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain("RESOURCE_EXHAUSTED");
  });

  it.each([null, "", "   ", "none", " None ", "NONE"])(
    "skips Gemini when the key is %j",
    async (apiKey) => {
      const send = vi.fn(async (_req: unknown) => geminiResponse(digest));
      const { ai, calls } = mockAi(() => toolCall(digest));
      const r = await runAiDigest(db, ai, { ...base, gemini: gemini(send, apiKey) });
      expect(send).not.toHaveBeenCalled();
      expect(r.model).toBe(PRIMARY);
      expect(calls).toHaveLength(1);
    },
  );

  it("moves on after a network error, a timeout abort, or unparseable output", async () => {
    const failures = [
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.reject(new DOMException("timed out", "TimeoutError")),
      async () => new Response("<html>bad gateway</html>", { status: 200 }),
      async () => geminiResponse({ insights: [], ideas: [] }),
    ];
    for (const fail of failures) {
      ({ db, d1 } = await createTestDb());
      await d1.exec(demoSeedSql(AS_OF));
      const { ai } = mockAi(() => toolCall(digest));
      const r = await runAiDigest(db, ai, { ...base, gemini: gemini(vi.fn(fail)) });
      expect(r.model).toBe(PRIMARY);
      expect(r.insights).toBe(2);
    }
  });

  it("passes the abort signal with a 25 s timeout by default", async () => {
    const send = vi.fn(async (_req: unknown) => geminiResponse(digest));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { ai } = mockAi(() => toolCall(digest));
    await runAiDigest(db, ai, { ...base, gemini: gemini(send) });
    expect(timeout).toHaveBeenCalledWith(25_000);
  });

  it("returns zero counts and does not throw when Gemini and both Workers AI models fail", async () => {
    const send = vi.fn(async (_req: unknown) => geminiResponse({}, 500));
    const { ai, calls } = mockAi(() => {
      throw new Error("down");
    });
    const r = await runAiDigest(db, ai, { ...base, gemini: gemini(send) });
    expect(r).toEqual({ insights: 0, ideas: 0, model: PRIMARY });
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.model)).toEqual([PRIMARY, FALLBACK]);
  });
});

describe("what the model is sent (no PII)", () => {
  it("contains no emails, member names or Razorpay ids, for Gemini and Workers AI alike", async () => {
    const members = (await d1.prepare("select name, email from members").all()).results as Array<{
      name: string;
      email: string;
    }>;
    expect(members.length).toBeGreaterThan(0);
    // Humans type free text into idea titles; it must be scrubbed.
    await createIdea(
      db,
      {
        title: `Ask ${members[0]!.name} (${members[0]!.email}) about pay_demo_00001`,
        category: "ops",
        impact: 5,
        confidence: 5,
        ease: 5,
      },
      { actorId: null },
    );
    const send = vi.fn(async (_req: unknown) => geminiResponse({}, 500));
    const { ai, calls } = mockAi(() => {
      throw new Error("down");
    });
    await runAiDigest(db, ai, {
      ...base,
      gemini: { apiKey: SECRET_KEY, model: GEMINI_MODEL, send },
    });

    const bodies = [
      JSON.stringify((send.mock.calls[0]![0] as { body: unknown }).body),
      ...calls.map((c) => JSON.stringify(c.inputs)),
    ];
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body).not.toContain("@");
      expect(body).not.toMatch(/\b(pay|sub|rfnd|setl)_[A-Za-z0-9]{6,}/);
      expect(body).not.toContain(SECRET_KEY);
      for (const m of members) {
        expect(body).not.toContain(m.name);
        expect(body).not.toContain(m.email);
      }
      expect(body).toContain("Ask [team member]");
    }
  });

  it("states the SEBI constraints in the system prompt", async () => {
    const { ai, calls } = mockAi(() => toolCall(digest));
    await runAiDigest(db, ai, base);
    const system = JSON.stringify(calls[0]!.inputs.messages);
    expect(system).toMatch(/buy or sell tips/);
    expect(system).toMatch(/P&L screenshots/);
    expect(system).toMatch(/live or recent market data/);
  });
});

describe("validation and persistence", () => {
  it("clips out-of-range numbers and drops invalid items without failing the run", async () => {
    const messy = {
      insights: [
        { title: "Valid one", body: "Body text", severity: "WARNING" },
        { title: "x", body: "too short title", severity: "info" },
        { title: "Bad severity", body: "Body text", severity: "catastrophic" },
        { title: "Missing body", severity: "info" },
        "garbage",
        null,
      ],
      ideas: [
        { title: "Clipped scores", category: "Revenue", impact: 99, confidence: 0, ease: "7.4" },
        { title: "Bad category", category: "vibes", impact: 5, confidence: 5, ease: 5 },
        { title: "Not a number", category: "cost", impact: "high", confidence: 5, ease: 5 },
        {
          title: "Negative rupees",
          category: "ops",
          impact: 5,
          confidence: 5,
          ease: 5,
          expectedMonthlyRupees: -50,
        },
        {
          title: "Huge rupees",
          category: "ops",
          impact: 5,
          confidence: 5,
          ease: 5,
          expectedMonthlyRupees: 1e15,
        },
        {
          title: "Fractional",
          category: "ops",
          impact: 5,
          confidence: 5,
          ease: 5,
          expectedMonthlyRupees: 1234.567,
        },
      ],
    };
    const { ai } = mockAi(() => toolCall(messy));
    const r = await runAiDigest(db, ai, base);
    expect(r).toEqual({ insights: 1, ideas: 4, model: PRIMARY });
    const ideas = new Map(
      (await listIdeas(db, { limit: 100 }))
        .filter((i) => i.source === "ai" && !i.id.startsWith("demo_"))
        .map((i) => [i.title, i]),
    );
    expect(ideas.get("Clipped scores")).toMatchObject({
      impact: 10,
      confidence: 1,
      ease: 7,
      category: "revenue",
    });
    expect(ideas.get("Negative rupees")!.expectedValuePaise).toBeNull();
    expect(ideas.get("Huge rupees")!.expectedValuePaise).toBe(10_000_000 * 100);
    expect(ideas.get("Fractional")!.expectedValuePaise).toBe(123_457);
    const [insight] = (await listInsights(db, { limit: 100 })).filter((i) => i.source === "ai");
    expect(insight).toMatchObject({ title: "Valid one", severity: "warn" });
  });

  it("caps at 4 insights and 5 ideas", async () => {
    const many = {
      insights: Array.from({ length: 9 }, (_, i) => ({
        title: `Insight number ${i}`,
        body: "Body text",
        severity: "info",
      })),
      ideas: Array.from({ length: 9 }, (_, i) => ({
        title: `Idea number ${i}`,
        category: "ops",
        impact: 5,
        confidence: 5,
        ease: 5,
      })),
    };
    expect(parseDigest(many).insights).toHaveLength(MAX_AI_INSIGHTS);
    const { ai } = mockAi(() => toolCall(many));
    const r = await runAiDigest(db, ai, base);
    expect(r).toMatchObject({ insights: MAX_AI_INSIGHTS, ideas: MAX_AI_IDEAS });
  });

  it("skips ideas whose title matches an existing open idea (case/punctuation-insensitive)", async () => {
    await createIdea(
      db,
      {
        title: "bundle two courses AT a discount!",
        category: "revenue",
        impact: 5,
        confidence: 5,
        ease: 5,
      },
      { actorId: null },
    );
    // A dropped idea is not "open", so the same title may come back.
    await createIdea(
      db,
      {
        title: "Cancel unused software seats",
        category: "cost",
        impact: 5,
        confidence: 5,
        ease: 5,
        status: "dropped",
      },
      { actorId: null },
    );
    const dupInBatch = {
      ...digest,
      ideas: [...digest.ideas, { ...digest.ideas[1]!, title: "CANCEL unused software seats." }],
    };
    const { ai } = mockAi(() => toolCall(dupInBatch));
    const r = await runAiDigest(db, ai, base);
    expect(r.ideas).toBe(1);
    const titles = (await listIdeas(db, { limit: 100 })).map((i) => i.title);
    expect(titles.filter((t) => /bundle two courses/i.test(t))).toHaveLength(1);
    expect(titles.filter((t) => /cancel unused software seats/i.test(t))).toHaveLength(2);
  });

  it("re-running in the same week does not duplicate insights or ideas", async () => {
    const { ai } = mockAi(() => toolCall(digest));
    expect(await runAiDigest(db, ai, base)).toMatchObject({ insights: 2, ideas: 2 });
    expect(await runAiDigest(db, ai, base)).toMatchObject({ insights: 0, ideas: 0 });
    expect(await runAiDigest(db, ai, { ...base, asOf: "2026-12-22" })).toMatchObject({
      insights: 2, // new ISO week, new keys
      ideas: 0, // same open ideas
    });
  });

  it("passes the actor through to the audit trail", async () => {
    await d1.exec(
      "insert into members (id, name, email, role, type) values ('m_actor','Actor Person','actor@example.com','owner','partner')",
    );
    const { ai } = mockAi(() => toolCall(digest));
    await runAiDigest(db, ai, { ...base, actorId: "m_actor" });
    const rows = (
      await d1
        .prepare(
          "select count(*) as c from audit_log where actor_member_id = 'm_actor' and action like 'idea.%'",
        )
        .all()
    ).results as Array<{ c: number }>;
    expect(rows[0]!.c).toBe(2);
  });

  it("drops items that would breach the SEBI constraints", async () => {
    const risky = {
      insights: [
        {
          title: "Share weekly buy tips",
          body: "Post stock tips to grow the channel.",
          severity: "info",
        },
        { title: "Tidy up the pricing page", body: "Show one price per course.", severity: "info" },
      ],
      ideas: [
        {
          title: "Post P&L screenshots from live trades",
          category: "marketing",
          impact: 9,
          confidence: 9,
          ease: 9,
        },
        {
          title: "Run a free webinar on risk basics",
          category: "marketing",
          impact: 6,
          confidence: 6,
          ease: 7,
          description: "Use a clearly dated historical example.",
        },
      ],
    };
    const { ai } = mockAi(() => toolCall(risky));
    expect(await runAiDigest(db, ai, base)).toMatchObject({ insights: 1, ideas: 1 });
  });
});

describe("helpers", () => {
  it("isoWeekLabel", () => {
    expect(isoWeekLabel("2026-12-15")).toBe("2026-W51");
    expect(isoWeekLabel("2026-12-14")).toBe("2026-W51");
    expect(isoWeekLabel("2026-12-13")).toBe("2026-W50");
    expect(isoWeekLabel("2027-01-01")).toBe("2026-W53");
    expect(isoWeekLabel("2024-12-30")).toBe("2025-W01");
  });

  it("slugify", () => {
    expect(slugify("  Cut SaaS: 3 unused tools!! ")).toBe("cut-saas-3-unused-tools");
    expect(slugify("x".repeat(100)).length).toBeLessThanOrEqual(60);
  });

  it("violatesSebiGuard is narrow enough not to flag ordinary advice", () => {
    expect(violatesSebiGuard("Offer a live class on budgeting", "Cut ad spend")).toBe(false);
    expect(violatesSebiGuard("Share intraday signals")).toBe(true);
    expect(violatesSebiGuard("Guaranteed returns webinar")).toBe(true);
    expect(violatesSebiGuard("Teach with live market data")).toBe(true);
  });

  it("extractDigestJson handles every shape and rejects empties", () => {
    expect(extractDigestJson(toolCall(digest))).toEqual(digest);
    expect(extractDigestJson(responsesCall(digest))).toEqual(digest);
    expect(extractDigestJson({ output_text: JSON.stringify(digest) })).toEqual(digest);
    expect(extractDigestJson(llama(JSON.stringify(digest)))).toEqual(digest);
    expect(extractDigestJson(digest)).toEqual(digest);
    expect(extractDigestJson(`noise {"a": "}"} tail`)).toEqual({ a: "}" });
    expect(() => extractDigestJson({ choices: [{ message: { content: null } }] })).toThrow();
    expect(() => extractDigestJson("nothing")).toThrow();
  });
});
