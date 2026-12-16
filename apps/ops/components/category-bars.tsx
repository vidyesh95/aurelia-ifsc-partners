"use client";

import { Tags } from "lucide-react";
import { useMemo, useState } from "react";
import { DataTable, type Column, type Row } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ViewToggle, type ChartView } from "@/components/view-toggle";
import { formatINR, formatPercent } from "@/lib/format";
import type { CategoryTotal } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Expenses by group as horizontal bars, largest first. One series, so every bar is categorical
 * slot 1 (colour never encodes magnitude). Bars are 16px, with a 4px rounded data end and a
 * square baseline; the single value label sits outside the bar end so it can never be clipped.
 * Each row is the hover/focus target and carries the exact amount and share.
 */

const LABEL_GUTTER = "4.75rem"; // room reserved at the right for the value label

interface CategoryBarsProps {
  data: CategoryTotal[];
  title?: string;
  subtitle?: string;
  className?: string;
}

export function CategoryBars({
  data,
  title = "Expenses by group",
  subtitle = "Financial year to date",
  className,
}: CategoryBarsProps) {
  const [view, setView] = useState<ChartView>("chart");

  const sorted = useMemo(
    () => [...data].filter((d) => d.amount > 0).sort((a, b) => b.amount - a.amount),
    [data],
  );
  const total = sorted.reduce((acc, d) => acc + d.amount, 0);
  const max = sorted[0]?.amount ?? 0;

  const columns: Column[] = [
    { key: "group", header: "Group", rowHeader: true },
    { key: "amount", header: "Amount", kind: "money" },
    { key: "share", header: "Share", kind: "percent" },
  ];
  const rows: Row[] = sorted.map((d) => ({
    id: d.group,
    group: d.group,
    amount: d.amount,
    share: total > 0 ? (d.amount / total) * 100 : null,
  }));

  return (
    <section
      aria-label={title}
      className={cn("flex flex-col rounded-lg border border-border bg-surface p-4", className)}
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">{title}</h2>
          <p className="text-xs text-muted">{subtitle}</p>
        </div>
        {sorted.length > 0 ? (
          <ViewToggle value={view} onChange={setView} label={`${title} view`} />
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="No expenses yet"
          description="Spending will be grouped here as soon as expenses are booked."
          className="border-0 py-10"
        />
      ) : view === "table" ? (
        <DataTable columns={columns} rows={rows} caption={`${title}, ${subtitle}`} />
      ) : (
        <TooltipProvider delayDuration={100}>
          <ul className="mb-4 space-y-3">
            {sorted.map((d) => {
              const ratio = max > 0 ? d.amount / max : 0;
              return (
                <li key={d.group}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div
                        tabIndex={0}
                        className="group grid cursor-default grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3 rounded-sm text-sm outline-offset-4 sm:grid-cols-[11rem_minmax(0,1fr)]"
                      >
                        <span className="truncate text-muted group-hover:text-fg" title={d.group}>
                          {d.group}
                        </span>
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="block h-4 min-w-0.5 rounded-r-[4px] bg-series-1 transition-[filter] duration-150 group-hover:brightness-110"
                            style={{ width: `calc((100% - ${LABEL_GUTTER}) * ${ratio})` }}
                          />
                          <span className="whitespace-nowrap font-medium tabular-nums text-fg">
                            {formatINR(d.amount, { compact: true })}
                          </span>
                        </span>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent side="top" align="start">
                      <div className="font-medium">{d.group}</div>
                      <div className="mt-0.5 tabular-nums">
                        <span className="font-semibold">
                          {formatINR(d.amount, { decimals: 0 })}
                        </span>
                        <span className="text-muted">
                          {" "}
                          · {formatPercent(total > 0 ? (d.amount / total) * 100 : null)} of total
                        </span>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
          <div className="mt-auto flex items-baseline justify-between gap-3 border-t border-border pt-3 text-sm">
            <span className="text-muted">Total</span>
            <span className="font-semibold tabular-nums text-fg">
              {formatINR(total, { compact: true })}
            </span>
          </div>
        </TooltipProvider>
      )}
    </section>
  );
}
