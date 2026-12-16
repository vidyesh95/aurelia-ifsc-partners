/** CSV writing helpers for exports. Pure. */

/** Integer paise as a plain decimal rupee string: 1180000 -> "11800.00". No floats. */
export function paiseToDecimal(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * One CSV cell. Text starting with = + - @ tab or CR is prefixed with an apostrophe so
 * spreadsheet apps do not run it as a formula (CSV injection). Numbers pass untouched.
 */
export function csvCell(
  value: string | number | null | undefined,
  opts: { numeric?: boolean } = {},
): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (!opts.numeric && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvRow(cells: Array<string | number | null | undefined | { n: string }>): string {
  return (
    cells
      .map((c) =>
        typeof c === "object" && c !== null ? csvCell(c.n, { numeric: true }) : csvCell(c),
      )
      .join(",") + "\r\n"
  );
}

export const LEDGER_CSV_HEADER = csvRow([
  "date",
  "entry_id",
  "memo",
  "source",
  "external_ref",
  "account_code",
  "account_name",
  "debit_rupees",
  "credit_rupees",
  "member_id",
  "product_id",
  "receipt_key",
]);
