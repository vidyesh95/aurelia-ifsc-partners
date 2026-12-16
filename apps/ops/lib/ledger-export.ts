/**
 * Ledger CSV export, one calendar month per request.
 *
 * A month is small enough to build fully in memory (hard cap, see MAX_EXPORT_ENTRIES), so the
 * route reads everything FIRST and only then returns a plain body. There is no stream that could
 * fail after the 200 status has been sent, and the request stays inside the free plan's D1 query
 * budget (2 queries per 100 entries, so at most 20).
 */
import { listEntries, type Db } from "@aurelia/db";
import { csvRow, LEDGER_CSV_HEADER, paiseToDecimal } from "./csv-export";
import { ServiceError } from "./errors";
import { monthRange } from "./format";

export const MAX_EXPORT_ENTRIES = 1000;
const PAGE = 100;

export function isMonthKey(value: string | null | undefined): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** The CSV (with BOM and header) for `month`, oldest entry first. Throws ServiceError(400) over the cap. */
export async function exportMonthCsv(
  db: Db,
  month: string,
  maxEntries = MAX_EXPORT_ENTRIES,
): Promise<string> {
  if (!isMonthKey(month)) throw new ServiceError(400, "month must look like 2026-11");
  const range = monthRange(month);
  const entries: Awaited<ReturnType<typeof listEntries>>["entries"] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listEntries>> = await listEntries(db, {
      range,
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    });
    entries.push(...page.entries);
    if (entries.length > maxEntries) {
      throw new ServiceError(
        400,
        `${month} has more than ${maxEntries} entries, which is too many to export in one file. ` +
          "Filter the ledger instead, or ask for an export by date range from the CLI.",
      );
    }
    cursor = page.nextCursor;
  } while (cursor);

  let out = `﻿${LEDGER_CSV_HEADER}`;
  for (const e of entries.reverse()) {
    for (const l of e.lines) {
      out += csvRow([
        e.date,
        e.id,
        e.memo,
        e.source,
        e.externalRef,
        l.accountCode,
        l.accountName,
        { n: paiseToDecimal(l.debit) },
        { n: paiseToDecimal(l.credit) },
        l.memberId,
        l.productId,
        e.receiptKey,
      ]);
    }
  }
  return out;
}
