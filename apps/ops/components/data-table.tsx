"use client";

import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { useMemo, useState } from "react";
import { SEVERITY_RANK, SeverityBadge } from "@/components/severity-badge";
import { formatCount, formatDay, formatINR } from "@/lib/format";
import type { Severity } from "@/lib/types";
import { cn } from "@/lib/utils";

export type CellValue = string | number | null;

/**
 * Columns are declarative (not render functions) so server components can pass them across the
 * client boundary.
 */
export interface Column {
  key: string;
  header: string;
  kind?: "text" | "money" | "money-compact" | "number" | "percent" | "date" | "severity";
  /** Defaults to right for numeric kinds, left otherwise. */
  align?: "left" | "right";
  sortable?: boolean;
  /** Prefix positive money with "+". */
  sign?: boolean;
  /** Hide below the `md` breakpoint to keep narrow screens readable. */
  hideOnMobile?: boolean;
  /** Mark the column that names the row (rendered as the row header). */
  rowHeader?: boolean;
  /** Keep the cell on one line. Always on for numeric, date and severity kinds. */
  nowrap?: boolean;
}

export type Row = Record<string, CellValue>;

interface DataTableProps {
  columns: Column[];
  rows: Row[];
  caption?: string;
  initialSort?: { key: string; direction: "asc" | "desc" };
  className?: string;
}

const NUMERIC = new Set(["money", "money-compact", "number", "percent"]);

function sortValue(column: Column, value: CellValue): string | number | null {
  if (value === null) return null;
  if (column.kind === "severity") return SEVERITY_RANK[value as Severity] ?? 99;
  return value;
}

function renderCell(column: Column, value: CellValue) {
  if (value === null || value === "") return <span className="text-subtle">-</span>;
  switch (column.kind) {
    case "money":
      return formatINR(Number(value), { sign: column.sign });
    case "money-compact":
      return formatINR(Number(value), { compact: true, sign: column.sign });
    case "number":
      return formatCount(Number(value));
    case "percent":
      return `${Number(value).toFixed(1)}%`;
    case "date":
      return formatDay(String(value));
    case "severity":
      return <SeverityBadge severity={value as Severity} />;
    default:
      return String(value);
  }
}

/** A sortable, dense table with tabular numerals. Nulls always sort last. */
export function DataTable({ columns, rows, caption, initialSort, className }: DataTableProps) {
  const [sort, setSort] = useState(initialSort ?? null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((c) => c.key === sort.key);
    if (!column) return rows;
    const dir = sort.direction === "asc" ? 1 : -1;
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const av = sortValue(column, a.row[column.key] ?? null);
        const bv = sortValue(column, b.row[column.key] ?? null);
        if (av === null && bv === null) return a.index - b.index;
        if (av === null) return 1;
        if (bv === null) return -1;
        const cmp =
          typeof av === "number" && typeof bv === "number"
            ? av - bv
            : String(av).localeCompare(String(bv), "en");
        return cmp !== 0 ? cmp * dir : a.index - b.index;
      })
      .map((x) => x.row);
  }, [rows, columns, sort]);

  function toggle(key: string) {
    setSort((current) =>
      current?.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: "asc" },
    );
  }

  return (
    <div className={cn("scroll-thin overflow-x-auto", className)}>
      <table className="w-full border-collapse text-sm tabular-nums">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr className="border-b border-border-strong">
            {columns.map((column) => {
              const numeric = NUMERIC.has(column.kind ?? "text");
              const align = column.align ?? (numeric ? "right" : "left");
              const active = sort?.key === column.key;
              const sortable = column.sortable !== false;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={
                    active ? (sort?.direction === "asc" ? "ascending" : "descending") : undefined
                  }
                  className={cn(
                    "whitespace-nowrap px-3 py-2 text-xs font-medium text-muted",
                    align === "right" ? "text-right" : "text-left",
                    column.hideOnMobile && "hidden md:table-cell",
                  )}
                >
                  {sortable ? (
                    <button
                      type="button"
                      onClick={() => toggle(column.key)}
                      className={cn(
                        "-mx-1.5 inline-flex cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 transition-colors duration-150 hover:bg-raised hover:text-fg",
                        align === "right" && "flex-row-reverse",
                        active && "text-fg",
                      )}
                    >
                      {column.header}
                      {active ? (
                        sort?.direction === "asc" ? (
                          <ArrowUp aria-hidden className="size-3" />
                        ) : (
                          <ArrowDown aria-hidden className="size-3" />
                        )
                      ) : (
                        <ChevronsUpDown aria-hidden className="size-3 text-subtle" />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, rowIndex) => (
            <tr
              key={String(row.id ?? rowIndex)}
              className="border-b border-border transition-colors duration-150 last:border-b-0 hover:bg-raised"
            >
              {columns.map((column) => {
                const numeric = NUMERIC.has(column.kind ?? "text");
                const align = column.align ?? (numeric ? "right" : "left");
                const className = cn(
                  "px-3 py-2.5 align-middle",
                  align === "right" ? "text-right" : "text-left",
                  (column.nowrap || (column.kind !== undefined && column.kind !== "text")) &&
                    "whitespace-nowrap",
                  column.hideOnMobile && "hidden md:table-cell",
                );
                const content = renderCell(column, row[column.key] ?? null);
                return column.rowHeader ? (
                  <th key={column.key} scope="row" className={cn(className, "font-medium text-fg")}>
                    {content}
                  </th>
                ) : (
                  <td key={column.key} className={className}>
                    {content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
