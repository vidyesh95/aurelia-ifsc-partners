/**
 * zod schemas shared by server actions (FormData) and the JSON API. One definition means the
 * API and the UI validate identically. Form values arrive as strings; `formToObject` drops
 * empty fields so optional keys really are absent.
 */
import { GST_STATE_CODES, IMPACT_TAGS, isValidDate, parseRupees, type Paise } from "@aurelia/core";
import { z } from "zod";
import { ServiceError } from "./errors";

// -- primitives -------------------------------------------------------------------------------

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine(isValidDate, "That is not a real date");

const optionalDate = dateSchema.optional();

/** Booleans from JSON (true/false) or an HTML checkbox ("on"). */
export const boolish = z
  .union([z.boolean(), z.enum(["on", "true", "1", "false", "0", "off"])])
  .transform((v) => v === true || v === "on" || v === "true" || v === "1");

const rupeeString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .pipe(z.string().min(1, "Enter an amount"));

/** Parse rupees text into paise; throws ServiceError with a field error when invalid. */
export function rupeesToPaise(
  value: string,
  field: string,
  opts: { allowZero?: boolean } = {},
): Paise {
  let paise: number;
  try {
    paise = parseRupees(value);
  } catch (e) {
    const message = e instanceof RangeError ? e.message : "Enter a valid amount";
    throw new ServiceError(400, message, { [field]: [message] });
  }
  if (paise < 0 || (paise === 0 && !opts.allowZero)) {
    const message = opts.allowZero
      ? "Amount cannot be negative"
      : "Amount must be greater than zero";
    throw new ServiceError(400, message, { [field]: [message] });
  }
  return paise;
}

const memo = z
  .string()
  .trim()
  .min(1, "Describe what this is")
  .max(300, "Keep it under 300 characters");
const shortText = (max = 200) => z.string().trim().max(max);
const id = z.string().trim().min(1).max(64);
const gstRate = z.coerce.number().int("Whole basis points").min(0).max(4000);
const supply = z.enum(["intra", "inter"]);
/**
 * Idempotency nonce carried by the manual entry forms (a UUID made when the form renders). The
 * service turns it into `externalRef = manual:<nonce>`, so a double submit posts once.
 */
const nonce = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid form token; reload the page");

/** The externalRef to post with: an explicit one wins, otherwise the form nonce. */
export function entryExternalRef(input: {
  externalRef?: string | undefined;
  nonce?: string | undefined;
}): string | undefined {
  return input.externalRef ?? (input.nonce ? `manual:${input.nonce}` : undefined);
}

// -- finance ----------------------------------------------------------------------------------

export const expenseSchema = z.object({
  date: optionalDate,
  amountRupees: rupeeString,
  gstRateBp: gstRate.optional(),
  amountIncludesGst: boolish.optional(),
  expenseAccount: id,
  /** "business", a member id, or a member email. */
  paidBy: shortText(254).default("business"),
  memo,
  supply: supply.optional(),
  claimInputCredit: boolish.optional(),
  externalRef: shortText(200).optional(),
  nonce: nonce.optional(),
  productId: id.optional(),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

export const incomeSchema = z.object({
  date: optionalDate,
  amountRupees: rupeeString,
  gstRateBp: gstRate.optional(),
  amountIncludesGst: boolish.optional(),
  revenueAccount: id,
  memo,
  productId: id.optional(),
  supply: supply.optional(),
  externalRef: shortText(200).optional(),
  nonce: nonce.optional(),
});
export type IncomeInput = z.infer<typeof incomeSchema>;

/** Fields shared by capital in, drawings and reimbursements. */
const memberMoneyFields = {
  date: optionalDate,
  /** Member id or email (forms send an id). */
  memberId: id.optional(),
  /** CLI / API spelling. */
  memberEmail: shortText(254).optional(),
  amountRupees: rupeeString,
  memo: shortText(300).optional(),
  externalRef: shortText(200).optional(),
  nonce: nonce.optional(),
};

function needsMember(v: { memberId?: string | undefined; memberEmail?: string | undefined }) {
  return v.memberId !== undefined || v.memberEmail !== undefined;
}
const MEMBER_REQUIRED = { message: "Choose a member", path: ["memberId"] };

export const capitalInSchema = z
  .object({ ...memberMoneyFields, depositAccount: id.optional() })
  .refine(needsMember, MEMBER_REQUIRED);
export type CapitalInInput = z.infer<typeof capitalInSchema>;

/** Partner takes money out: Dr 3100, Cr bank (or `fromAccount`). */
export const drawingSchema = z
  .object({ ...memberMoneyFields, fromAccount: id.optional() })
  .refine(needsMember, MEMBER_REQUIRED);
export type DrawingInput = z.infer<typeof drawingSchema>;

export const reimburseSchema = z
  .object({ ...memberMoneyFields, fromAccount: id.optional() })
  .refine(needsMember, MEMBER_REQUIRED);
export type ReimburseInput = z.infer<typeof reimburseSchema>;

export const reverseSchema = z.object({
  entryId: id,
  date: optionalDate,
  /**
   * Which date the reversing entry carries: "today" (default) or "original", the date of the
   * entry being reversed. An explicit `date` wins over both.
   */
  dateChoice: z.enum(["today", "original"]).default("today"),
  memo: shortText(300).optional(),
});
export type ReverseInput = z.infer<typeof reverseSchema>;

// -- work -------------------------------------------------------------------------------------

/** "1:30", "1.5", "90m", "2h", "2h 15m" -> minutes. Throws RangeError when unreadable. */
export function parseDuration(input: string): number {
  const text = input.trim().toLowerCase();
  let minutes: number | null = null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(text))) {
    minutes = Number(m[1]) * 60 + Number(m[2]);
  } else if (
    (m = /^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?$/.exec(text)) &&
    (m[1] || m[2])
  ) {
    minutes = Math.round(Number(m[1] ?? 0) * 60) + Number(m[2] ?? 0);
  } else if ((m = /^(\d+(?:\.\d+)?)$/.exec(text))) {
    minutes = Math.round(Number(m[1]) * 60);
  }
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
    throw new RangeError('Enter hours as "1:30" or "1.5"');
  }
  if (minutes > 24 * 60) throw new RangeError("A single log cannot exceed 24 hours");
  return minutes;
}

const durationField = z
  .string()
  .trim()
  .min(1, "Enter the time spent")
  .transform((v, ctx) => {
    try {
      return parseDuration(v);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: e instanceof Error ? e.message : "Invalid time" });
      return z.NEVER;
    }
  });

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v), "Must start with http:// or https://");

/** Form version: a "duration" text field. */
export const workLogFormSchema = z.object({
  date: optionalDate,
  duration: durationField,
  taskId: id.optional(),
  note: z.string().trim().min(1, "Say what you worked on").max(500),
  deliverableUrl: httpUrl.optional(),
});

/** API version: `minutes` is a number. */
export const workLogApiSchema = z.object({
  date: optionalDate,
  minutes: z
    .number()
    .int("Whole minutes")
    .min(1)
    .max(24 * 60),
  taskId: id.optional(),
  note: z.string().trim().min(1, "note is required").max(500),
  deliverableUrl: httpUrl.optional(),
});
export type WorkLogInput = {
  date?: string | undefined;
  minutes: number;
  taskId?: string | undefined;
  note: string;
  deliverableUrl?: string | undefined;
};

const recurrence = z
  .string()
  .trim()
  .regex(
    /^(daily|weekly:[1-7]|monthly:([1-9]|[12]\d|3[01]))$/,
    'Use "daily", "weekly:1-7" or "monthly:1-31"',
  );

export const TASK_STATUS_VALUES = ["todo", "doing", "blocked", "done"] as const;

export const taskSchema = z.object({
  title: z.string().trim().min(1, "Give the task a title").max(200),
  description: shortText(2000).optional(),
  assigneeId: id.optional(),
  priority: z.coerce.number().int().min(1).max(4).default(3),
  impact: z.enum(IMPACT_TAGS).default("ops"),
  dueOn: optionalDate,
  estimate: durationField.optional(),
  recurrence: recurrence.optional(),
  status: z.enum(TASK_STATUS_VALUES).optional(),
});
export type TaskFormInput = z.infer<typeof taskSchema>;

export const taskStatusSchema = z.object({
  taskId: id,
  status: z.enum(TASK_STATUS_VALUES),
});

// -- content / insights -----------------------------------------------------------------------

export const contentSchema = z.object({
  kind: z.enum(["free", "premium"]),
  platform: z.enum(["youtube", "premium_site", "class"]),
  title: z.string().trim().min(1, "Give it a title").max(200),
  status: z.enum(["idea", "scripting", "recording", "editing", "published"]),
  productId: id.optional(),
  youtubeId: shortText(32).optional(),
  url: httpUrl.optional(),
  creatorId: id.optional(),
  editorId: id.optional(),
  publishedAt: optionalDate,
});
export type ContentFormInput = z.infer<typeof contentSchema>;

const score = z.coerce.number().int("Whole number").min(1, "1 to 10").max(10, "1 to 10");

export const ideaSchema = z.object({
  title: z.string().trim().min(1, "Give the idea a title").max(200),
  description: shortText(2000).optional(),
  category: z.enum(["revenue", "cost", "product", "marketing", "ops"]),
  impact: score,
  confidence: score,
  ease: score,
  status: z.enum(["suggested", "backlog", "testing", "won", "lost", "dropped"]).optional(),
  result: shortText(2000).optional(),
  expectedValueRupees: rupeeString.optional(),
});
export type IdeaFormInput = z.infer<typeof ideaSchema>;

export const insightStatusSchema = z.object({
  insightId: id,
  status: z.enum(["acked", "actioned", "dismissed"]),
});

// -- settings / admin -------------------------------------------------------------------------

export const businessSettingsSchema = z.object({
  businessName: shortText(120).default(""),
  gstRegistered: boolish.default(false),
  gstin: shortText(15).optional(),
  homeStateCode: z
    .string()
    .trim()
    .refine((v) => v in GST_STATE_CODES, "Pick a state")
    .optional(),
  gstFiling: z.enum(["monthly", "qrmp"]),
});

export const productSchema = z.object({
  productId: id.optional(),
  kind: z.enum(["course", "plan", "live_class", "channel", "other"]),
  name: z.string().trim().min(1, "Name the product").max(120),
  priceRupees: z.string().trim().optional(),
  active: boolish.default(false),
});

export const memberSchema = z.object({
  memberId: id.optional(),
  name: z.string().trim().min(1, "Enter a name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  role: z.enum(["owner", "partner", "member", "viewer"]),
  type: z.enum(["partner", "employee", "contractor"]),
  joinedOn: optionalDate,
  active: boolish.default(false),
});

// -- helpers ----------------------------------------------------------------------------------

/** FormData -> plain object. Empty strings are dropped; File values are ignored. */
export function formToObject(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value !== "string") continue;
    if (key.startsWith("$ACTION")) continue; // React server action plumbing
    const trimmed = value.trim();
    if (trimmed === "") continue;
    out[key] = trimmed;
  }
  return out;
}
