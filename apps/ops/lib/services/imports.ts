/**
 * CSV imports.
 *
 * Flow: the browser uploads the CSV once for a PREVIEW. The server parses it, suggests accounts,
 * flags duplicates and returns the normalized rows. Committing then happens in small slices:
 * each request carries only its own rows as JSON (at most one slice), the server re-validates
 * every field, recomputes the dedupe refs for just those rows and posts them. The file is never
 * re-parsed per slice, and the browser never gets to name an arbitrary ref or account that has
 * not been checked against the chart of accounts.
 *
 * The CSV-in/window-out path (`commitImport`) remains for the JSON API (Razorpay settlements).
 */
import {
  razorpaySettlement,
  todayIST,
  type EntryDraft,
  type AccountDef,
  type Paise,
} from "@aurelia/core";
import {
  createContentBulk,
  listMembers,
  postEntry,
  recordImport,
  schema,
  upsertContentMetrics,
  chunk,
  type ContentMetricsInput,
} from "@aurelia/db";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import {
  bankOccurrences,
  bankRef,
  IMPORT_LIMITS,
  parseAdsenseCsv,
  parseBankCsv,
  parseRazorpaySettlementCsv,
  parseYoutubeStudioCsv,
  suggestBankAccount,
  suggestPartner,
  type BankMapping,
  type RowProblem,
} from "../csv";
import { ServiceError } from "../errors";
import { assertRole, MIN_ROLE } from "../permissions";
import { dateSchema } from "../schemas";
import { actorIdOf, activeAccountDefs, type ServiceCtx } from "./ctx";

/**
 * Ledger rows committed per request. Each posted entry costs about 5 D1 statements (accounts,
 * duplicate check, entry + lines + audit batch) and the Workers free plan allows 50 per
 * invocation, so a slice must stay small. Asserted with the test D1's query counter.
 */
export const IMPORT_SLICE = 6;

/**
 * Studio rows per request. Studio rows are written in bulk (one lookup, one bulk create, one
 * metrics upsert), so a slice can be much larger; 50 rows is about 20 statements.
 */
export const STUDIO_SLICE = 50;

export function sliceSizeFor(kind: ImportKind): number {
  return kind === "studio" ? STUDIO_SLICE : IMPORT_SLICE;
}

export type ImportKind = "bank" | "razorpay" | "adsense" | "studio";

export const IMPORT_KIND_LABEL: Record<ImportKind, string> = {
  bank: "Bank statement",
  razorpay: "Razorpay settlements",
  adsense: "YouTube AdSense earnings",
  studio: "YouTube Studio video metrics",
};

export interface ImportOptions {
  bankMapping?: Partial<BankMapping>;
  /** Date applied to Studio rows that carry no date column. */
  studioDate?: string;
  /** Create unknown Studio videos as free published content. */
  createMissingVideos?: boolean;
  /** Per bank row index: account code to post against, or "skip". */
  accountOverrides?: Record<number, string>;
  /** Per bank row index: member id for per-member accounts (2000, 3000, 3100). */
  memberOverrides?: Record<number, string>;
  filename?: string;
  /**
   * Commit only rows [offset, offset + limit) of the file (CSV path, used by the JSON API).
   * Each posted entry costs about 5 D1 statements, so commits are limited to IMPORT_SLICE rows.
   */
  window?: { offset: number; limit: number };
}

export type PlanStatus = "new" | "duplicate" | "skip" | "unmatched";

export interface PlanRow {
  index: number;
  line: number;
  date: string;
  description: string;
  /** Paise for ledger imports; views for Studio. */
  amount: number;
  direction?: "debit" | "credit";
  ref: string | null;
  /** Account the row will post against (bank rows, editable in the preview). */
  account: string | null;
  /** Member for per-member accounts (bank rows, editable in the preview). */
  memberId?: string | null;
  status: PlanStatus;
  note?: string;
  /** Bank: which occurrence (1-based) of identical date|amount|narration this row is. */
  occurrence?: number;
  /** Razorpay settlement id. */
  settlementId?: string;
  /** AdSense month, `YYYY-MM`. */
  month?: string;
  /** Studio fields. */
  video?: { videoId: string; title: string; watchMinutes: number; subsGained: number };
}

export interface ImportPlan {
  kind: ImportKind;
  rows: PlanRow[];
  problems: RowProblem[];
  headers: string[];
  mapping: Partial<BankMapping>;
  counts: { rows: number; toCreate: number; duplicates: number; skipped: number };
  /** Studio only: the file has no date column, so a date is required. */
  needsDate: boolean;
}

export async function existingRefs(
  db: ServiceCtx["db"],
  refs: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const part of chunk([...new Set(refs)], 90)) {
    if (part.length === 0) continue;
    const rows = await db
      .select({ ref: schema.journalEntries.externalRef })
      .from(schema.journalEntries)
      .where(inArray(schema.journalEntries.externalRef, part));
    for (const r of rows) if (r.ref) found.add(r.ref);
  }
  return found;
}

function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Booking date of an AdSense month: its last day, but never in the future. */
function adsenseDate(month: string): string {
  const today = todayIST();
  const end = monthEnd(month);
  return end > today ? today : end;
}

function guardSize(csv: string): void {
  if (csv.length > IMPORT_LIMITS.maxBytes) {
    throw new ServiceError(
      400,
      "That file is too large (limit 1 MB). Split it and import in parts.",
    );
  }
}

function guardRows(count: number): void {
  if (count > IMPORT_LIMITS.maxRows) {
    throw new ServiceError(
      400,
      `That file has ${count} rows; the limit is ${IMPORT_LIMITS.maxRows} per import. Split it and import in parts.`,
    );
  }
}

async function knownVideoIds(db: ServiceCtx["db"], videoIds: readonly string[]) {
  const found = new Map<string, string>();
  for (const part of chunk([...new Set(videoIds)], 90)) {
    if (part.length === 0) continue;
    const rows = await db
      .select({ id: schema.content.id, youtubeId: schema.content.youtubeId })
      .from(schema.content)
      .where(inArray(schema.content.youtubeId, part));
    for (const f of rows) if (f.youtubeId) found.set(f.youtubeId, f.id);
  }
  return found;
}

export async function buildImportPlan(
  ctx: ServiceCtx,
  kind: ImportKind,
  csv: string,
  options: ImportOptions = {},
): Promise<ImportPlan> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  guardSize(csv);
  const empty = { headers: [] as string[], mapping: {} as Partial<BankMapping>, needsDate: false };

  let rows: PlanRow[] = [];
  let problems: RowProblem[] = [];
  let extra = empty;

  if (kind === "bank") {
    const parsed = parseBankCsv(csv, options.bankMapping);
    guardRows(parsed.rows.length);
    const occurrences = bankOccurrences(parsed.rows);
    const refs = await Promise.all(parsed.rows.map((r, i) => bankRef(r, occurrences[i]!)));
    const accounts = await activeAccountDefs(ctx.db);
    const perMember = new Set(accounts.filter((a) => a.perMember).map((a) => a.code));
    // Only needed to recognise a partner named in a debit narration (one query, preview only).
    const partners = parsed.rows.some((r) => r.direction === "debit")
      ? (await listMembers(ctx.db)).map((m) => ({ id: m.id, name: m.name, type: m.type }))
      : [];
    rows = parsed.rows.map((r, index) => {
      const override = options.accountOverrides?.[index];
      let account: string;
      let memberId: string | null = options.memberOverrides?.[index] ?? null;
      if (override && override !== "skip") {
        account = override;
      } else {
        // Money paid out to a named partner is a drawing, not an "other expense".
        const partner = r.direction === "debit" ? suggestPartner(r.narration, partners) : null;
        if (partner) {
          account = "3100";
          memberId ??= partner;
        } else {
          account = suggestBankAccount(r.narration, r.direction);
        }
      }
      if (!perMember.has(account)) memberId = null;
      return {
        index,
        line: r.line,
        date: r.date,
        description: r.narration,
        amount: r.amount,
        direction: r.direction,
        ref: refs[index]!,
        account,
        memberId,
        occurrence: occurrences[index]!,
        status: override === "skip" ? ("skip" as const) : ("new" as const),
      };
    });
    problems = parsed.problems;
    extra = { headers: parsed.headers, mapping: parsed.mapping, needsDate: false };
  } else if (kind === "razorpay") {
    const parsed = parseRazorpaySettlementCsv(csv);
    guardRows(parsed.rows.length);
    rows = parsed.rows.map((r, index) => ({
      index,
      line: r.line,
      date: r.date,
      description: `Razorpay settlement ${r.settlementId}`,
      amount: r.amount,
      ref: `razorpay:settlement:${r.settlementId}`,
      settlementId: r.settlementId,
      account: null,
      status: "new" as const,
    }));
    problems = parsed.problems;
  } else if (kind === "adsense") {
    const parsed = parseAdsenseCsv(csv);
    guardRows(parsed.rows.length);
    rows = parsed.rows.map((r, index) => ({
      index,
      line: r.line,
      date: adsenseDate(r.month),
      description: `YouTube AdSense ${r.month}`,
      amount: r.amount,
      ref: `youtube:${r.month}`,
      month: r.month,
      account: "4100",
      status: "new" as const,
    }));
    problems = parsed.problems;
  } else {
    const parsed = parseYoutubeStudioCsv(csv);
    guardRows(parsed.rows.length);
    const known = await knownVideoIds(
      ctx.db,
      parsed.rows.map((r) => r.videoId),
    );
    const fallbackDate = options.studioDate ?? null;
    rows = parsed.rows.map((r, index) => {
      const matched = known.has(r.videoId);
      const willCreate = !matched && options.createMissingVideos === true;
      return {
        index,
        line: r.line,
        date: r.date ?? fallbackDate ?? "",
        description: r.title ? `${r.title} (${r.videoId})` : r.videoId,
        amount: r.views,
        ref: null,
        account: null,
        video: {
          videoId: r.videoId,
          title: r.title,
          watchMinutes: r.watchMinutes,
          subsGained: r.subsGained,
        },
        status: matched || willCreate ? ("new" as const) : ("unmatched" as const),
        ...(willCreate ? { note: "Will be created as free content" } : {}),
        ...(!matched && !willCreate ? { note: "No content with this YouTube id" } : {}),
      };
    });
    problems = parsed.problems;
    extra = { headers: [], mapping: {}, needsDate: !parsed.hasDateColumn };
  }

  const win = options.window;
  const inWindow = (i: number) => !win || (i >= win.offset && i < win.offset + win.limit);
  const dupes = await existingRefs(
    ctx.db,
    rows.flatMap((r) => (r.ref && inWindow(r.index) ? [r.ref] : [])),
  );
  rows = rows.map((r) =>
    r.ref && dupes.has(r.ref) && r.status === "new"
      ? { ...r, status: "duplicate" as const, note: "Already imported" }
      : r,
  );

  const scoped = win ? rows.filter((r) => inWindow(r.index)) : rows;
  const counts = {
    rows: rows.length,
    toCreate: scoped.filter((r) => r.status === "new").length,
    duplicates: scoped.filter((r) => r.status === "duplicate").length,
    skipped: scoped.filter((r) => r.status === "skip" || r.status === "unmatched").length,
  };
  return { kind, rows, problems, ...extra, counts };
}

export interface ImportResult {
  rows: number;
  created: number;
  duplicates: number;
  skipped: number;
  problems: RowProblem[];
}

function bankDraft(
  row: PlanRow,
  accounts: readonly AccountDef[],
  validMembers: ReadonlySet<string>,
): EntryDraft {
  const code = row.account ?? "5900";
  const account = accounts.find((a) => a.code === code);
  if (!account || code === "1000") {
    throw new ServiceError(400, `Row on line ${row.line}: "${code}" is not a usable account`);
  }
  let memberId: string | undefined;
  if (account.perMember) {
    if (!row.memberId || !validMembers.has(row.memberId)) {
      throw new ServiceError(
        400,
        `Row on line ${row.line}: choose the member for ${code} ${account.name}`,
        { memberId: ["Choose a member"] },
      );
    }
    memberId = row.memberId;
  }
  const amount = row.amount as Paise;
  const credit = row.direction === "credit";
  const bankSide = { accountCode: "1000", debit: credit ? amount : 0, credit: credit ? 0 : amount };
  const otherSide = {
    accountCode: code,
    debit: credit ? 0 : amount,
    credit: credit ? amount : 0,
    ...(memberId ? { memberId } : {}),
  };
  return {
    date: row.date,
    memo: row.description || "Bank transaction",
    source: "import",
    externalRef: row.ref!,
    lines: credit ? [bankSide, otherSide] : [otherSide, bankSide],
  };
}

export interface CommitOutcome {
  created: number;
  duplicates: number;
  skipped: number;
  videosCreated: number;
}

/**
 * Post a set of already-validated rows. Callers pass at most one slice. Ledger rows must carry
 * their `ref`; rows whose status is not "new" are skipped.
 */
async function commitPlanRows(
  ctx: ServiceCtx,
  kind: ImportKind,
  rows: readonly PlanRow[],
  options: Pick<ImportOptions, "studioDate" | "createMissingVideos">,
): Promise<CommitOutcome> {
  const actor = { actorId: actorIdOf(ctx.viewer) };
  const out: CommitOutcome = { created: 0, duplicates: 0, skipped: 0, videosCreated: 0 };

  if (kind === "studio") {
    const live = rows.filter((r) => r.status === "new" || r.status === "unmatched");
    out.skipped += rows.length - live.length;
    if (live.some((r) => !r.date)) {
      throw new ServiceError(400, "Choose the date these metrics belong to", {
        studioDate: ["Choose a date"],
      });
    }
    const known = await knownVideoIds(
      ctx.db,
      live.map((r) => r.video!.videoId),
    );
    // Videos not in Content yet: create them in ONE bulk insert (one per distinct video id).
    const missing = new Map<string, PlanRow>();
    for (const r of live) {
      if (!known.has(r.video!.videoId) && !missing.has(r.video!.videoId)) {
        missing.set(r.video!.videoId, r);
      }
    }
    if (options.createMissingVideos === true && missing.size > 0) {
      const toCreate = [...missing.values()];
      const { ids } = await createContentBulk(
        ctx.db,
        toCreate.map((r) => ({
          kind: "free" as const,
          platform: "youtube" as const,
          title: r.video!.title || r.video!.videoId,
          status: "published" as const,
          youtubeId: r.video!.videoId,
          publishedAt: r.date || todayIST(),
        })),
        actor,
      );
      toCreate.forEach((r, i) => known.set(r.video!.videoId, ids[i]!));
      out.videosCreated = ids.length;
    }
    const metrics: ContentMetricsInput[] = [];
    for (const r of live) {
      const contentId = known.get(r.video!.videoId);
      if (!contentId) {
        out.skipped++;
        continue;
      }
      // Studio knows nothing about site clicks: omit the field so stored clicks are kept.
      metrics.push({
        contentId,
        date: r.date,
        views: r.amount,
        watchMinutes: r.video!.watchMinutes,
        subsGained: r.video!.subsGained,
      });
    }
    out.created = await upsertContentMetrics(ctx.db, metrics, actor);
    return out;
  }

  const accounts = await activeAccountDefs(ctx.db);
  const wanted = new Set(
    rows.flatMap((r) => (r.status === "new" && r.memberId ? [r.memberId] : [])),
  );
  const validMembers = new Set<string>();
  if (wanted.size > 0) {
    const found = await ctx.db
      .select({ id: schema.members.id, active: schema.members.active })
      .from(schema.members)
      .where(inArray(schema.members.id, [...wanted]));
    for (const m of found) if (m.active) validMembers.add(m.id);
  }
  for (const row of rows) {
    if (row.status === "duplicate") {
      out.duplicates++;
      continue;
    }
    if (row.status !== "new") {
      out.skipped++;
      continue;
    }
    let draft: EntryDraft;
    if (kind === "bank") draft = bankDraft(row, accounts, validMembers);
    else if (kind === "razorpay") {
      draft = razorpaySettlement({
        date: row.date,
        settlementId: row.settlementId ?? row.ref!.slice("razorpay:settlement:".length),
        amount: row.amount,
        source: "razorpay",
        accounts,
      });
    } else {
      draft = {
        date: row.date,
        memo: row.description,
        source: "youtube",
        externalRef: row.ref!,
        lines: [
          { accountCode: "1000", debit: row.amount, credit: 0 },
          { accountCode: "4100", debit: 0, credit: row.amount },
        ],
      };
    }
    const result = await postEntry(ctx.db, draft, actor);
    if (result.created) out.created++;
    else out.duplicates++;
  }
  return out;
}

async function recordImportFile(
  ctx: ServiceCtx,
  kind: ImportKind,
  info: { filename?: string | undefined; rowCount: number },
  summary: Record<string, number>,
): Promise<void> {
  const importKind = kind === "adsense" || kind === "studio" ? "youtube" : kind;
  await recordImport(
    ctx.db,
    {
      kind: importKind,
      filename: info.filename,
      rowCount: info.rowCount,
      details: { importer: kind, ...summary },
    },
    { actorId: actorIdOf(ctx.viewer) },
  );
}

/** CSV in, one window out. Used by the JSON API; the wizard uses `commitImportSlice`. */
export async function commitImport(
  ctx: ServiceCtx,
  kind: ImportKind,
  csv: string,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const plan = await buildImportPlan(ctx, kind, csv, options);
  const win = options.window;
  if (win && win.limit > sliceSizeFor(kind)) {
    throw new ServiceError(400, `Commit at most ${sliceSizeFor(kind)} rows per request`);
  }
  if (kind === "studio" && plan.needsDate && !options.studioDate) {
    throw new ServiceError(400, "Choose the date these metrics belong to", {
      studioDate: ["Choose a date"],
    });
  }
  const inWindow = (r: PlanRow) =>
    !win || (r.index >= win.offset && r.index < win.offset + win.limit);
  const slice = plan.rows.filter(
    (r) => inWindow(r) && (r.status === "new" || r.status === "unmatched"),
  );
  const outcome = await commitPlanRows(ctx, kind, slice, options);

  const result: ImportResult = {
    rows: plan.counts.rows,
    created: outcome.created,
    duplicates: plan.counts.duplicates,
    skipped: plan.counts.skipped,
    problems: plan.problems,
  };
  // One `imports` record per file (written with the first window).
  if (!win || win.offset === 0) {
    await recordImportFile(
      ctx,
      kind,
      { filename: options.filename, rowCount: plan.counts.rows },
      { created: outcome.created, duplicates: plan.counts.duplicates },
    );
  }
  return result;
}

// -- slice commit (the wizard) -----------------------------------------------------------------

/** One row as the browser sends it back. Everything is re-validated; `ref` is never accepted. */
const sliceRowSchema = z.object({
  line: z.number().int().min(0).max(10_000_000),
  date: z.union([dateSchema, z.literal("")]),
  description: z.string().max(500),
  amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  direction: z.enum(["debit", "credit"]).optional(),
  account: z.string().max(20).nullable().optional(),
  memberId: z.string().max(64).nullable().optional(),
  occurrence: z.number().int().min(1).max(IMPORT_LIMITS.maxRows).optional(),
  settlementId: z
    .string()
    .regex(/^[^\s]{1,80}$/)
    .optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  video: z
    .object({
      videoId: z.string().min(1).max(32),
      title: z.string().max(300),
      watchMinutes: z.number().min(0).max(1e9),
      subsGained: z.number().int().min(-1e9).max(1e9),
    })
    .optional(),
});
type SliceRow = z.infer<typeof sliceRowSchema>;

function bad(line: number, message: string): never {
  throw new ServiceError(400, `Row on line ${line}: ${message}`);
}

/** Validate one slice row for `kind` and recompute its ref. */
async function normalizeSliceRow(kind: ImportKind, r: SliceRow, index: number): Promise<PlanRow> {
  const base = {
    index,
    line: r.line,
    date: r.date,
    description: r.description,
    amount: r.amount,
    status: "new" as const,
  };
  if (kind === "studio") {
    if (!r.video) bad(r.line, "missing video details");
    return {
      ...base,
      amount: r.amount,
      ref: null,
      account: null,
      video: {
        videoId: r.video.videoId,
        title: r.video.title,
        watchMinutes: Math.round(r.video.watchMinutes),
        subsGained: r.video.subsGained,
      },
    };
  }
  if (r.amount <= 0) bad(r.line, "the amount must be greater than zero");
  if (kind === "bank") {
    if (!r.date) bad(r.line, "missing date");
    if (!r.direction) bad(r.line, "missing debit or credit");
    return {
      ...base,
      direction: r.direction,
      account: r.account ?? null,
      memberId: r.memberId ?? null,
      ref: await bankRef(
        { date: r.date, amount: r.amount, narration: r.description },
        r.occurrence ?? 1,
      ),
      status: r.account === "skip" ? ("skip" as const) : ("new" as const),
    };
  }
  if (kind === "razorpay") {
    if (!r.date) bad(r.line, "missing date");
    if (!r.settlementId) bad(r.line, "missing settlement id");
    return {
      ...base,
      settlementId: r.settlementId,
      ref: `razorpay:settlement:${r.settlementId}`,
      account: null,
    };
  }
  // adsense: the booking date follows from the month, so it is not taken from the browser.
  if (!r.month) bad(r.line, "missing month");
  return {
    ...base,
    date: adsenseDate(r.month),
    description: `YouTube AdSense ${r.month}`,
    month: r.month,
    ref: `youtube:${r.month}`,
    account: "4100",
  };
}

export interface SliceRequest {
  kind: ImportKind;
  /** The rows of THIS slice only (at most `sliceSizeFor(kind)`). */
  rows: unknown;
  options?: Pick<ImportOptions, "studioDate" | "createMissingVideos">;
  /** Sent with the first slice of a file: writes the single `imports` record. */
  first?: { filename?: string | undefined; rowCount: number };
}

export interface SliceResult extends CommitOutcome {
  rows: number;
}

/**
 * Commit one slice of previewed rows. Re-validates each row, recomputes dedupe refs for these
 * rows only (one `externalRef` lookup), then posts. Stays well under 50 D1 queries per call.
 */
export async function commitImportSlice(ctx: ServiceCtx, req: SliceRequest): Promise<SliceResult> {
  assertRole(ctx.viewer.role, MIN_ROLE.finance);
  const { kind } = req;
  const max = sliceSizeFor(kind);
  if (!Array.isArray(req.rows) || req.rows.length === 0) {
    throw new ServiceError(400, "No rows to import");
  }
  if (req.rows.length > max) {
    throw new ServiceError(400, `Send at most ${max} rows per request`);
  }
  const parsed = z.array(sliceRowSchema).safeParse(req.rows);
  if (!parsed.success) {
    throw new ServiceError(400, "Some rows could not be read. Preview the file again.");
  }
  const rows = await Promise.all(parsed.data.map((r, i) => normalizeSliceRow(kind, r, i)));

  if (kind !== "studio") {
    const dupes = await existingRefs(
      ctx.db,
      rows.flatMap((r) => (r.ref && r.status === "new" ? [r.ref] : [])),
    );
    for (const r of rows) {
      if (r.ref && r.status === "new" && dupes.has(r.ref)) r.status = "duplicate";
    }
  }

  const outcome = await commitPlanRows(ctx, kind, rows, req.options ?? {});
  if (req.first) {
    await recordImportFile(ctx, kind, req.first, {
      created: outcome.created,
      duplicates: outcome.duplicates,
    });
  }
  return { rows: rows.length, ...outcome };
}
