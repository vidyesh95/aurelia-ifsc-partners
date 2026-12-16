import type { ReactNode } from "react";
import { formatBp, formatCount, formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface StaticColumn<T> {
  header: string;
  /** Plain value, rendered by `kind`; or use `render` for custom cells. */
  value?: (row: T) => string | number | null;
  render?: (row: T) => ReactNode;
  kind?: "text" | "money" | "number" | "bp";
  align?: "left" | "right";
  hideOnMobile?: boolean;
  rowHeader?: boolean;
  nowrap?: boolean;
}

function cell<T>(col: StaticColumn<T>, row: T): ReactNode {
  if (col.render) return col.render(row);
  const v = col.value?.(row) ?? null;
  if (v === null || v === "") return <span className="text-subtle">-</span>;
  switch (col.kind) {
    case "money":
      return formatINR(Number(v));
    case "number":
      return formatCount(Number(v));
    case "bp":
      return formatBp(Number(v));
    default:
      return String(v);
  }
}

/**
 * Server-rendered table (no client JS, no sorting). Cheaper than DataTable for long or static
 * lists, which matters on the 10 ms CPU budget.
 */
export function StaticTable<T>({
  columns,
  rows,
  caption,
  rowKey,
  className,
}: {
  columns: StaticColumn<T>[];
  rows: T[];
  caption: string;
  rowKey: (row: T) => string;
  className?: string;
}) {
  return (
    <div className={cn("overflow-x-auto rounded-lg border border-border bg-surface", className)}>
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-left">
            {columns.map((c) => {
              const right =
                c.align === "right" || (c.align === undefined && c.kind && c.kind !== "text");
              return (
                <th
                  key={c.header}
                  scope="col"
                  className={cn(
                    "whitespace-nowrap px-3 py-2 text-xs font-medium text-muted",
                    right && "text-right",
                    c.hideOnMobile && "hidden md:table-cell",
                  )}
                >
                  {c.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => {
                const right =
                  c.align === "right" || (c.align === undefined && c.kind && c.kind !== "text");
                const Tag = c.rowHeader ? "th" : "td";
                return (
                  <Tag
                    key={c.header}
                    {...(c.rowHeader ? { scope: "row" as const } : {})}
                    className={cn(
                      "px-3 py-2 align-top",
                      c.rowHeader ? "text-left font-medium text-fg" : "text-fg",
                      right && "text-right tabular-nums",
                      (c.nowrap || right) && "whitespace-nowrap",
                      c.hideOnMobile && "hidden md:table-cell",
                    )}
                  >
                    {cell(c, row)}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
