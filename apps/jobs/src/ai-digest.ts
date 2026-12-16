/**
 * Weekly AI digest.
 *
 * Privacy: the model only ever sees the AGGREGATES from `loadDigestPayload` (@aurelia/db): KPI
 * numbers, monthly totals, counts, idea and insight titles. No member names/emails, customer data
 * or Razorpay ids (titles are scrubbed there).
 *
 * Providers, tried in order until one yields something usable (the cron never throws):
 *   1. Gemini via Cloudflare AI Gateway (only when GEMINI_API_KEY is set; prepaid balance)
 *   2. Workers AI `AI_MODEL` (gpt-oss-120b, free plan)
 *   3. Workers AI `AI_FALLBACK_MODEL` (Llama 3.3, JSON mode)
 * A missing key, HTTP error (429/quota/billing included), timeout or unparseable output logs a
 * one-line reason (never the key, payload or response body) and moves on.
 *
 * Cost (Workers AI): one run is roughly 3k input + 1.5k output tokens. On gpt-oss-120b ($0.35/M in, $0.75/M
 * out) that is about 370 neurons, against the free plan's 10k neurons/day, so a weekly run plus a
 * few manual runs from the dashboard fits easily. Reasoning tokens add to the output, hence the
 * 3000-token cap.
 * CPU: the run is almost all waiting on D1 and the model, which does not count toward the
 * free plan's 10 ms CPU limit; the payload is built from SQL aggregates.
 *
 * Failure policy: this runs from a cron and from the dashboard. If the AI call fails or returns
 * junk we log and return zero counts instead of throwing.
 */
import { todayIST } from "@aurelia/core";
import {
  IDEA_CATEGORIES,
  createIdea,
  listIdeas,
  loadDigestPayload,
  upsertInsights,
  type Db,
  type DigestPayload,
} from "@aurelia/db";
import { z } from "zod";
import { describeError } from "./http.ts";

/** Minimal slice of the Workers AI binding (so tests can mock it). */
export interface AiLike {
  run(
    model: string,
    inputs: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
}

/** Sends one Gemini `generateContent` request (production: through AI Gateway). */
export type GeminiSend = (req: {
  model: string;
  apiKey: string;
  body: unknown;
  signal: AbortSignal;
}) => Promise<Response>;

export interface GeminiOptions {
  /** `GEMINI_API_KEY`. Missing, blank or the placeholder `none` = skip Gemini. */
  apiKey: string | undefined;
  /** e.g. `gemini-3.5-flash-lite` (`GEMINI_MODEL`). */
  model: string;
  send: GeminiSend;
  /** Default 25 s. */
  timeoutMs?: number;
}

export interface AiDigestOptions {
  actorId: string | null;
  /** Tried first when it has an API key. */
  gemini?: GeminiOptions;
  /** Workers AI model id (`env.AI_MODEL`), e.g. `@cf/openai/gpt-oss-120b`. */
  model: string;
  /** Used only when the primary call errors or yields nothing usable (`env.AI_FALLBACK_MODEL`). */
  fallbackModel?: string;
  /** AI Gateway id (`env.AI_GATEWAY_ID`); omitted = call the model directly. */
  gatewayId?: string;
  /** IST date the digest is for. Default: today. */
  asOf?: string;
  /** Output budget for reasoning models (reasoning tokens count). Default 3000. */
  maxTokens?: number;
  timeoutMs?: number;
}

export interface AiDigestResult {
  insights: number;
  ideas: number;
  /** The model that produced the saved results (the primary one when nothing was produced). */
  model: string;
}

export const MAX_AI_INSIGHTS = 4;
export const MAX_AI_IDEAS = 5;
/** gpt-oss reasons before answering and reasoning tokens count against this budget. */
const DEFAULT_MAX_TOKENS = 3000;
const GEMINI_TIMEOUT_MS = 25_000;
const OPEN_IDEA_STATUSES: readonly string[] = ["suggested", "backlog", "testing"];
/** Upper bound for `expectedMonthlyRupees` (Rs 1 crore / month). Anything above is clipped. */
const MAX_EXPECTED_RUPEES = 10_000_000;

// ---------------------------------------------------------------------------------------------
// Prompt and schema
// ---------------------------------------------------------------------------------------------

export const SYSTEM_PROMPT = `You are a pragmatic finance and growth advisor for an early-stage Indian education business: free YouTube lessons that lead to paid premium courses. Your readers are non-accountant founders, so write in plain, short sentences and explain any finance term in a few words.

Suggest concrete, low-cost experiments that can raise revenue and profit, and point out waste to cut. Every suggestion must be specific to the numbers in the data you are given. Quote the relevant figure when you can. Do not give generic advice. All amounts are in Indian rupees (Rs); the data is already in rupees.

HARD CONSTRAINTS (SEBI rules for educators). Never suggest, and never include in any insight or idea:
- giving buy or sell tips, calls, signals or any investment recommendation;
- showing returns, profits or P&L screenshots, or promising or implying returns;
- using live or recent market data in teaching (teach concepts with historical, clearly dated, or hypothetical examples only).
If an idea would need any of these, replace it with a compliant one.

Use only the data provided. If something is not in the data, do not invent it. Prefer experiments that cost little and can be judged within a month. Return structured output matching the requested schema, with no extra prose: at most ${MAX_AI_INSIGHTS} insights and at most ${MAX_AI_IDEAS} ideas. Use severity "warn" only for things that need attention soon; otherwise "info". Score impact, confidence and ease from 1 to 10 (10 = best). expectedMonthlyRupees is an optional rough estimate of extra monthly profit in rupees; leave it out when you cannot justify a number.`;

export const DIGEST_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["insights", "ideas"],
  properties: {
    insights: {
      type: "array",
      maxItems: MAX_AI_INSIGHTS,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "body", "severity"],
        properties: {
          title: { type: "string", maxLength: 120 },
          body: { type: "string", maxLength: 800 },
          severity: { type: "string", enum: ["info", "warn"] },
        },
      },
    },
    ideas: {
      type: "array",
      maxItems: MAX_AI_IDEAS,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "description", "category", "impact", "confidence", "ease"],
        properties: {
          title: { type: "string", maxLength: 120 },
          description: { type: "string", maxLength: 600 },
          category: { type: "string", enum: [...IDEA_CATEGORIES] },
          impact: { type: "integer", minimum: 1, maximum: 10 },
          confidence: { type: "integer", minimum: 1, maximum: 10 },
          ease: { type: "integer", minimum: 1, maximum: 10 },
          expectedMonthlyRupees: { type: "number", minimum: 0 },
        },
      },
    },
  },
} as const;

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

export const DIGEST_TOOL_NAME = "submit_digest";

function userText(payload: DigestPayload, how: "tool" | "json"): string {
  const ask =
    how === "tool"
      ? `Give your insights and experiment ideas by calling ${DIGEST_TOOL_NAME} once. If you cannot call a function, reply with ONLY a JSON object matching the schema (no prose, no code fences).`
      : "Give your insights and experiment ideas as a JSON object matching the schema.";
  return `Here is this week's business data (aggregates only). ${ask}\n\n${JSON.stringify(payload)}`;
}

export function buildMessages(
  payload: DigestPayload,
  how: "tool" | "json" = "tool",
): Array<{ role: string; content: string }> {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userText(payload, how) },
  ];
}

/** Gemini `generateContent` body: JSON mode with the digest schema, low thinking, ~1500 tokens. */
export function buildGeminiBody(payload: DigestPayload, maxOutputTokens = 1500): unknown {
  return {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [{ text: userText(payload, "json") }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: DIGEST_JSON_SCHEMA,
      maxOutputTokens,
      // Gemini 3.x takes a level (thinkingBudget is for 2.x). Reasoning counts toward the cap.
      thinkingConfig: { thinkingLevel: "LOW" },
    },
  };
}

/**
 * How to get structured output from a model:
 * - "tool": force one function call whose parameters are the digest schema (gpt-oss has no JSON
 *   mode on Workers AI). Reasoning effort is set for gpt-oss models.
 * - "json_schema": Workers AI JSON mode via `response_format` (Llama 3.3).
 */
export type StructuredStyle = "tool" | "json_schema";

export function styleFor(model: string): StructuredStyle {
  return /llama/i.test(model) ? "json_schema" : "tool";
}

export function buildAiInputs(
  model: string,
  payload: DigestPayload,
  maxTokens: number,
): Record<string, unknown> {
  const messages = buildMessages(payload, styleFor(model) === "tool" ? "tool" : "json");
  if (styleFor(model) === "json_schema") {
    return {
      messages,
      response_format: { type: "json_schema", json_schema: DIGEST_JSON_SCHEMA },
      max_tokens: maxTokens,
      temperature: 0.3,
    };
  }
  return {
    messages,
    tools: [
      {
        type: "function",
        function: {
          name: DIGEST_TOOL_NAME,
          description: "Submit the weekly insights and experiment ideas.",
          parameters: DIGEST_JSON_SCHEMA,
        },
      },
    ],
    tool_choice: { type: "function", function: { name: DIGEST_TOOL_NAME } },
    ...(/gpt-oss/i.test(model) ? { reasoning_effort: "medium" } : {}),
    max_tokens: maxTokens,
  };
}

// ---------------------------------------------------------------------------------------------
// Parsing (lenient: drop bad items, never fail the whole run)
// ---------------------------------------------------------------------------------------------

const clampScore = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return Math.min(10, Math.max(1, Math.round(n)));
};

const text = (max: number, min = 1) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max).trim())
    .pipe(z.string().min(min));

const insightItemSchema = z.object({
  title: text(120, 3),
  body: text(800, 3),
  severity: z
    .string()
    .transform((s) => s.trim().toLowerCase())
    .transform((s) => (s === "warning" ? "warn" : s))
    .pipe(z.enum(["info", "warn"])),
});

const scoreSchema = z.unknown().transform((v, ctx) => {
  const n = clampScore(v);
  if (n === null) {
    ctx.addIssue({ code: "custom", message: "not a number" });
    return z.NEVER;
  }
  return n;
});

const ideaItemSchema = z.object({
  title: text(120, 3),
  description: text(600, 0).optional(),
  category: z
    .string()
    .transform((s) => s.trim().toLowerCase())
    .pipe(z.enum(IDEA_CATEGORIES)),
  impact: scoreSchema,
  confidence: scoreSchema,
  ease: scoreSchema,
  expectedMonthlyRupees: z
    .unknown()
    .transform((v) => {
      const n = typeof v === "string" && v.trim() ? Number(v) : v;
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
      return Math.min(n, MAX_EXPECTED_RUPEES);
    })
    .optional(),
});

export type AiInsight = z.infer<typeof insightItemSchema>;
export type AiIdea = z.infer<typeof ideaItemSchema>;

/**
 * Guard for the SEBI hard constraints, in case the model ignores the prompt. Deliberately
 * narrow phrases so ordinary advice is not dropped.
 */
const SEBI_VIOLATIONS: readonly RegExp[] = [
  /\b(buy|sell)\s+(tips?|calls?|signals?|recommendations?)\b/i,
  /\b(stock|trading|intraday|options?|market|investment)\s+(tips?|calls?|signals?)\b/i,
  /\b(p\s?&\s?l|pnl|profits?|returns?|results?)\s+(screenshots?|proofs?)\b/i,
  /\bscreenshots?\s+of\s+(your\s+|our\s+|the\s+)?(p\s?&\s?l|pnl|profits?|returns?|trades?|gains?)\b/i,
  /\b(guaranteed|assured|sure[- ]shot)\s+(returns?|profits?|gains?)\b/i,
  /\b(live|real[- ]time|realtime)\s+(market|trading|trades?|charts?|prices?)\b/i,
  /\b(recent|latest|today'?s|current)\s+(market\s+data|trades?|market\s+moves?)\b/i,
];

export function violatesSebiGuard(...parts: Array<string | undefined>): boolean {
  const joined = parts.filter(Boolean).join(" \n ");
  return SEBI_VIOLATIONS.some((re) => re.test(joined));
}

/** First balanced top-level `{...}` in `text` (ignores braces inside strings). */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** JSON from model text: strips code fences, then parses the first JSON object found. */
function parseJsonText(text: string): unknown {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(stripped);
  } catch {
    const obj = firstJsonObject(stripped);
    if (obj === null) throw new SyntaxError("no JSON object in model output");
    return JSON.parse(obj);
  }
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Tool-call arguments arrive as a JSON string (OpenAI style) or an already-parsed object. */
const fromArguments = (args: unknown): unknown =>
  typeof args === "string" ? parseJsonText(args) : args;

/**
 * Pull the digest JSON out of whichever shape the model returned:
 * - chat-completions: `choices[0].message.tool_calls[0].function.arguments`, else `.content`
 * - Responses API: an `output[]` `function_call` item's `arguments`, else message text/`output_text`
 * - Llama JSON mode: `{ response: <object | JSON text> }`
 * - the digest object itself, or JSON text (optionally in code fences).
 */
export function extractDigestJson(raw: unknown): unknown {
  const top = asRecord(raw);
  if (!top) return typeof raw === "string" ? parseJsonText(raw) : raw;
  if (Array.isArray(top.choices)) {
    const message = asRecord(asRecord(top.choices[0])?.message);
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const call = asRecord(asRecord(calls[0])?.function);
    if (call?.arguments !== undefined) return fromArguments(call.arguments);
    const legacy = asRecord(message?.function_call);
    if (legacy?.arguments !== undefined) return fromArguments(legacy.arguments);
    if (typeof message?.content === "string") return parseJsonText(message.content);
    throw new SyntaxError("empty chat completion");
  }
  if (Array.isArray(top.candidates)) {
    // Gemini generateContent: candidates[0].content.parts[].text
    const parts = asRecord(asRecord(top.candidates[0])?.content)?.parts;
    const texts = Array.isArray(parts)
      ? parts.map((p) => asRecord(p)?.text).filter((t): t is string => typeof t === "string")
      : [];
    if (texts.length === 0) throw new SyntaxError("empty gemini response");
    return parseJsonText(texts.join(""));
  }
  if (Array.isArray(top.output)) {
    for (const item of top.output) {
      const it = asRecord(item);
      if (it?.type === "function_call" && it.arguments !== undefined) {
        return fromArguments(it.arguments);
      }
    }
    for (const item of top.output) {
      const it = asRecord(item);
      if (it?.type !== "message" || !Array.isArray(it.content)) continue;
      for (const part of it.content) {
        const text = asRecord(part)?.text;
        if (typeof text === "string" && text.includes("{")) return parseJsonText(text);
      }
    }
    if (typeof top.output_text === "string") return parseJsonText(top.output_text);
    throw new SyntaxError("empty responses output");
  }
  if (typeof top.output_text === "string") return parseJsonText(top.output_text);
  if ("response" in top) {
    return typeof top.response === "string" ? parseJsonText(top.response) : top.response;
  }
  return top;
}

export interface ParsedDigest {
  insights: AiInsight[];
  ideas: AiIdea[];
  dropped: number;
}

/** Throws only when the top-level shape is unusable (junk); individual bad items are dropped. */
export function parseDigest(raw: unknown): ParsedDigest {
  const top = z
    .object({
      insights: z.array(z.unknown()).default([]),
      ideas: z.array(z.unknown()).default([]),
    })
    .parse(extractDigestJson(raw));
  let dropped = 0;
  const insights: AiInsight[] = [];
  for (const item of top.insights) {
    const r = insightItemSchema.safeParse(item);
    if (r.success && !violatesSebiGuard(r.data.title, r.data.body)) insights.push(r.data);
    else dropped++;
  }
  const ideas: AiIdea[] = [];
  for (const item of top.ideas) {
    const r = ideaItemSchema.safeParse(item);
    if (r.success && !violatesSebiGuard(r.data.title, r.data.description)) ideas.push(r.data);
    else dropped++;
  }
  return {
    insights: insights.slice(0, MAX_AI_INSIGHTS),
    ideas: ideas.slice(0, MAX_AI_IDEAS),
    dropped,
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** ISO-8601 week label, e.g. 2026-12-14 -> "2026-W51". */
export function isoWeekLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); // Thursday of this ISO week
  const isoYear = d.getUTCFullYear();
  const week1 = new Date(Date.UTC(isoYear, 0, 4));
  week1.setUTCDate(week1.getUTCDate() - ((week1.getUTCDay() + 6) % 7) + 3);
  const week = 1 + Math.round((d.getTime() - week1.getTime()) / (7 * 86_400_000));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

/** Case/punctuation-insensitive form used to compare idea titles. */
export function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * `GEMINI_API_KEY` is declared with `bindings.secret()`, which `cf deploy` treats as required
 * (there is no optional secret), so "no Gemini" is spelled as the placeholder value `none`.
 * Blank, whitespace and `none` (any case) all mean no key.
 */
export function usableApiKey(raw: string | null | undefined): string | undefined {
  const key = raw?.trim();
  return key && key.toLowerCase() !== "none" ? key : undefined;
}

export async function runAiDigest(
  db: Db,
  ai: AiLike,
  opts: AiDigestOptions,
): Promise<AiDigestResult> {
  const result: AiDigestResult = { insights: 0, ideas: 0, model: opts.model };
  const asOf = opts.asOf ?? todayIST();
  try {
    const payload = await loadDigestPayload(db, asOf);
    const providers: Array<{ id: string; call: () => Promise<unknown> }> = [];
    const gemini = opts.gemini;
    const key = usableApiKey(gemini?.apiKey);
    if (gemini && key) {
      providers.push({
        id: `google-ai-studio/${gemini.model}`,
        call: async () => {
          const res = await gemini.send({
            model: gemini.model,
            apiKey: key,
            body: buildGeminiBody(payload),
            signal: AbortSignal.timeout(gemini.timeoutMs ?? GEMINI_TIMEOUT_MS),
          });
          // Status only: bodies can echo request details.
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        },
      });
    } else if (gemini) {
      console.warn('ai digest: no GEMINI_API_KEY (unset, blank or "none"), skipping Gemini');
    }
    for (const model of [opts.model, opts.fallbackModel]) {
      if (!model || providers.some((p) => p.id === model)) continue;
      providers.push({
        id: model,
        call: () => {
          const aiOptions: Record<string, unknown> = {
            signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
          };
          if (opts.gatewayId) aiOptions.gateway = { id: opts.gatewayId };
          return ai.run(
            model,
            buildAiInputs(model, payload, opts.maxTokens ?? DEFAULT_MAX_TOKENS),
            aiOptions,
          );
        },
      });
    }

    // Try each provider in order until one yields something usable.
    let parsed: ParsedDigest | null = null;
    let usedModel = opts.model;
    for (const provider of providers) {
      try {
        const candidate = parseDigest(await provider.call());
        if (candidate.dropped > 0) {
          console.warn(`ai digest (${provider.id}): dropped ${candidate.dropped} invalid item(s)`);
        }
        if (candidate.insights.length + candidate.ideas.length === 0) {
          console.warn(`ai digest (${provider.id}): nothing usable in the response`);
          continue;
        }
        parsed = candidate;
        usedModel = provider.id;
        break;
      } catch (err) {
        console.error(`ai digest (${provider.id}) failed: ${describeError(err)}`);
      }
    }
    if (!parsed) return result;
    result.model = usedModel;

    const week = isoWeekLabel(asOf);
    result.insights = await upsertInsights(
      db,
      parsed.insights.map((i) => ({
        severity: i.severity,
        title: i.title,
        body: i.body,
        metrics: {},
        dedupeKey: `ai:${week}:${slugify(i.title)}`,
      })),
      "ai",
      { actorId: opts.actorId },
    );

    const seen = new Set(
      (await listIdeas(db, { limit: 500 }))
        .filter((i) => OPEN_IDEA_STATUSES.includes(i.status))
        .map((i) => normaliseTitle(i.title)),
    );
    for (const idea of parsed.ideas) {
      const key = normaliseTitle(idea.title);
      if (seen.has(key)) continue;
      seen.add(key);
      await createIdea(
        db,
        {
          title: idea.title,
          description: idea.description || null,
          category: idea.category,
          impact: idea.impact,
          confidence: idea.confidence,
          ease: idea.ease,
          source: "ai",
          status: "suggested",
          expectedValuePaise:
            idea.expectedMonthlyRupees === undefined
              ? null
              : Math.round(idea.expectedMonthlyRupees * 100),
        },
        { actorId: opts.actorId },
      );
      result.ideas++;
    }
  } catch (err) {
    console.error(`ai digest failed: ${describeError(err)}`);
  }
  return result;
}
