import {
  formatINR,
  formatIndianInt,
  isPaise,
  KPI_DEFINITIONS,
  monthLabel,
  type KpiDefinition,
} from "@aurelia/core";
import type { EntryResult, ImportResult, KpiReport, Me, PnlReport, Task } from "./types.ts";

export type Align = "l" | "r";

/** Plain-text table: first row is the header; `aligns` sets per-column alignment. */
export function renderTable(rows: string[][], aligns: Align[], indent = ""): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, [...cell].length);
    });
  }
  const line = (row: string[]): string =>
    indent +
    row
      .map((cell, i) => {
        const pad = (widths[i] ?? 0) - [...cell].length;
        return aligns[i] === "r" ? " ".repeat(pad) + cell : cell + " ".repeat(pad);
      })
      .join("  ")
      .trimEnd();
  const [header, ...body] = rows;
  if (!header) return "";
  const rule = indent + widths.map((w) => "-".repeat(w)).join("  ");
  return [line(header), rule, ...body.map(line)].join("\n");
}

/** Basis points as a percentage with one decimal: 1850 -> "18.5%". */
export function formatBp(bp: number): string {
  const tenths = Math.round(Math.abs(bp) / 10);
  const text = `${Math.floor(tenths / 10)}.${tenths % 10}%`;
  return bp < 0 && tenths !== 0 ? `-${text}` : text;
}

function money(paise: number): string {
  return formatINR(paise);
}

function safeMonthLabel(key: string): string {
  try {
    return monthLabel(key);
  } catch {
    return key;
  }
}

export function formatPnl(report: PnlReport): string {
  const rows: string[][] = [["Month", "Income", "Expenses", "Net"]];
  for (const m of report.months) {
    rows.push([safeMonthLabel(m.month), money(m.income), money(m.expenses), money(m.net)]);
  }
  const { totals } = report;
  rows.push(["Total", money(totals.income), money(totals.expenses), money(totals.net)]);

  const lines = [`Profit & loss, FY ${report.fy}`, "", renderTable(rows, ["l", "r", "r", "r"])];
  lines.push("", `Margin: ${totals.marginBp === null ? "n/a" : formatBp(totals.marginBp)}`);

  const top = report.byAccount
    .filter((a) => a.type === "expense")
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  lines.push("", "Top expense accounts");
  if (top.length === 0) {
    lines.push("  (none)");
  } else {
    const share = (amount: number): string =>
      totals.expenses > 0 ? formatBp(Math.round((amount * 10_000) / totals.expenses)) : "";
    lines.push(
      renderTable(
        [
          ["Code", "Account", "Amount", "Share"],
          ...top.map((a) => [a.code, a.name, money(a.amount), share(a.amount)]),
        ],
        ["l", "l", "r", "r"],
        "  ",
      ),
    );
  }
  return lines.join("\n");
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Format one KPI value according to its unit. `null`/missing is "n/a". */
export function formatKpiValue(unit: KpiDefinition["unit"], value: unknown): string {
  if (value === null || value === undefined) return "n/a";
  if (!isNumber(value)) return String(value);
  switch (unit) {
    case "paise":
      return isPaise(value) ? money(value) : String(value);
    case "bp":
      return formatBp(value);
    case "months":
      return `${value.toFixed(1)} months`;
    case "count":
      return Number.isSafeInteger(value) ? formatIndianInt(value) : String(value);
    case "ratio":
      return `${value.toFixed(2)}x`;
  }
}

interface CostGrowthRow {
  group: string;
  current: number;
  previous: number;
  growthBp: number | null;
}

function isCostGrowthRows(value: unknown): value is CostGrowthRow[] {
  return (
    Array.isArray(value) &&
    value.every((r) => typeof r === "object" && r !== null && "group" in r && "current" in r)
  );
}

export function formatKpis(report: KpiReport): string {
  const lines = [`KPIs as of ${report.asOf}`];
  for (const def of KPI_DEFINITIONS) {
    const value = report.kpis[def.id];
    lines.push("");
    if (isCostGrowthRows(value)) {
      lines.push(def.label);
      if (value.length === 0) lines.push("  n/a");
      else {
        const rows = [
          ["Group", "Last month", "Month before", "Change"],
          ...value.map((r) => [
            r.group,
            money(r.current),
            money(r.previous),
            r.growthBp === null ? "n/a" : formatBp(r.growthBp),
          ]),
        ];
        lines.push(renderTable(rows, ["l", "r", "r", "r"], "  "));
      }
    } else {
      lines.push(`${def.label}: ${formatKpiValue(def.unit, value)}`);
    }
    lines.push(`  ${def.description}`);
  }
  return lines.join("\n");
}

export function formatMe(me: Me): string {
  return `${me.name} <${me.email}>\nRole: ${me.role}\nId: ${me.id}`;
}

export function formatTasks(tasks: Task[]): string {
  if (tasks.length === 0) return "No tasks.";
  const cell = (v: string | number | null | undefined): string =>
    v === null || v === undefined ? "-" : String(v);
  return renderTable(
    [
      ["ID", "Title", "Status", "Priority", "Impact", "Due", "Assignee"],
      ...tasks.map((t) => [
        t.id,
        t.title,
        t.status,
        cell(t.priority),
        cell(t.impact),
        cell(t.dueOn),
        cell(t.assigneeId),
      ]),
    ],
    ["l", "l", "l", "l", "l", "l", "l"],
  );
}

export function formatEntryResult(
  kind: "expense" | "income" | "capital" | "drawing",
  result: EntryResult,
  summary: string,
): string {
  return result.created
    ? `Recorded ${kind}: ${summary}\nEntry: ${result.entryId}`
    : `Already recorded (same --ref); nothing created.\nEntry: ${result.entryId}`;
}

export function formatImportCounts(result: ImportResult, dryRun: boolean): string {
  const lines = [
    `Rows in file:      ${formatIndianInt(result.rows)}`,
    `To create:         ${formatIndianInt(result.toCreate)}`,
    `Already imported:  ${formatIndianInt(result.duplicates)}`,
  ];
  if (!dryRun) lines.push(`Created:           ${formatIndianInt(result.created)}`);
  const problems = result.problems ?? [];
  if (problems.length > 0) {
    lines.push(`Skipped rows:      ${formatIndianInt(problems.length)}`);
    for (const p of problems.slice(0, 5)) lines.push(`  line ${p.line}: ${p.message}`);
    if (problems.length > 5) lines.push(`  ... and ${problems.length - 5} more`);
  }
  return lines.join("\n");
}

export interface DigestReport {
  asOf: string;
  payload: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** "monthlyNet" -> "Monthly net". */
function humanizeKey(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

/** Digest money is rupees with at most two decimals; show it like every other amount. */
function rupeesText(rupees: number): string {
  return money(Math.round(rupees * 100));
}

/** Digest KPI value: `{ label, unit: "rupees" | "percent" | ..., value }`. */
function formatDigestKpi(unit: unknown, value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  switch (unit) {
    case "rupees":
      return rupeesText(value);
    case "percent":
      return `${value}%`;
    case "months":
      return `${value.toFixed(1)} months`;
    case "ratio":
      return `${value.toFixed(2)}x`;
    default:
      return Number.isInteger(value) ? formatIndianInt(value) : String(value);
  }
}

function isDigestKpi(value: unknown): value is { label: string; unit: string; value: unknown } {
  return isRecord(value) && typeof value.label === "string" && "value" in value && "unit" in value;
}

/** Scalars get unit-aware formatting only when the key says so (`...Paise`, `...Bp`, `...Rupees`). */
function formatScalar(key: string, value: unknown): string {
  if (value === null || value === undefined) return "n/a";
  if (typeof value === "number") {
    if (/paise$/i.test(key) && isPaise(value)) return money(value);
    if (/bp$/i.test(key)) return formatBp(value);
    if (/rupees$/i.test(key)) return rupeesText(value);
    if (/percent$/i.test(key)) return `${value}%`;
    return Number.isInteger(value) ? formatIndianInt(value) : String(value);
  }
  return String(value);
}

function isScalar(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function renderValue(key: string, value: unknown, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const label = humanizeKey(key);
  if (isScalar(value)) return [`${pad}${label}: ${formatScalar(key, value)}`];

  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}${label}: none`];
    if (value.every(isScalar)) {
      return [`${pad}${label}: ${value.map((v) => formatScalar(key, v)).join(", ")}`];
    }
    if (value.every((v) => isRecord(v) && Object.values(v).every(isScalar))) {
      const rows = value as Array<Record<string, unknown>>;
      const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      const table = renderTable(
        [columns.map(humanizeKey), ...rows.map((r) => columns.map((c) => formatScalar(c, r[c])))],
        columns.map((c) => (rows.some((r) => typeof r[c] === "number") ? "r" : "l")),
        `${pad}  `,
      );
      return [`${pad}${label}`, table];
    }
    return [
      `${pad}${label}`,
      ...value.flatMap((item, i) => renderValue(`#${i + 1}`, item, depth + 1)),
    ];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return [`${pad}${label}: none`];
  return [`${pad}${label}`, ...entries.flatMap(([k, v]) => renderValue(k, v, depth + 1))];
}

/**
 * Readable summary of the digest. The payload is opaque, so this is a generic renderer:
 * a `kpis` object is shown with the core KPI labels and units; everything else is printed by key.
 */
export function formatDigest(report: DigestReport): string {
  const lines = [`Business digest as of ${report.asOf}`];
  if (!isRecord(report.payload)) {
    lines.push("", ...renderValue("payload", report.payload, 0));
    return lines.join("\n");
  }
  for (const [key, value] of Object.entries(report.payload)) {
    lines.push("");
    if (key === "kpis" && isRecord(value)) {
      lines.push("KPIs");
      for (const def of KPI_DEFINITIONS) {
        const entry = value[def.id];
        if (isDigestKpi(entry)) {
          lines.push(`  ${entry.label}: ${formatDigestKpi(entry.unit, entry.value)}`);
        } else if (def.id in value && !Array.isArray(entry)) {
          lines.push(`  ${def.label}: ${formatKpiValue(def.unit, entry)}`);
        }
      }
      for (const [k, v] of Object.entries(value)) {
        if (!KPI_DEFINITIONS.some((d) => d.id === k) || Array.isArray(v)) {
          lines.push(...renderValue(k, v, 1));
        }
      }
    } else {
      lines.push(...renderValue(key, value, 0));
    }
  }
  return lines.join("\n");
}
