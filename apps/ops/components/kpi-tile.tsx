"use client";

import { ArrowDownRight, ArrowUpRight, Info, Minus } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { computeDelta } from "@/lib/delta";
import { formatCount, formatINR, formatMonths, formatPercent } from "@/lib/format";
import type { KpiDefinitionView, KpiValue } from "@/lib/types";
import { cn } from "@/lib/utils";

/** "—" for a value that cannot be computed yet, with the reason in a tooltip. */
function NullValue({ hint }: { hint: string }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} aria-label={`No value yet. ${hint}`} className="cursor-help">
            —
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" align="start">
          {hint}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function formatValue(unit: KpiDefinitionView["unit"], value: number | null): string {
  if (value === null) return "-";
  switch (unit) {
    case "paise":
      return formatINR(value, { compact: true });
    case "percent":
      return formatPercent(value);
    case "months":
      return formatMonths(value);
    case "count":
      return formatCount(value);
  }
}

interface KpiTileProps {
  definition: KpiDefinitionView;
  kpi: KpiValue;
  className?: string;
}

/**
 * One headline figure: label, value, and the change against a named period.
 * The tile has no border of its own; groups of tiles share hairlines. The tooltip carries the
 * KPI's definition so a founder can always check what a number means.
 */
export function KpiTile({ definition, kpi, className }: KpiTileProps) {
  const delta = computeDelta(definition.unit, kpi.value, kpi.previous, kpi.goodDirection);
  const exact =
    definition.unit === "paise" && kpi.value !== null ? formatINR(kpi.value) : undefined;

  return (
    <div className={cn("flex flex-col gap-1.5 bg-surface px-4 py-3.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">{definition.label}</span>
        <TooltipProvider delayDuration={150}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`What is ${definition.label}?`}
                className="-m-1.5 flex size-7 cursor-help items-center justify-center rounded-md text-subtle transition-colors duration-150 hover:bg-raised hover:text-fg"
              >
                <Info aria-hidden className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              {definition.description}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div
        className="figure text-2xl font-semibold leading-tight text-fg"
        title={exact}
        data-kpi={definition.id}
      >
        {kpi.value === null && definition.nullHint ? (
          <NullValue hint={definition.nullHint} />
        ) : (
          formatValue(definition.unit, kpi.value)
        )}
      </div>

      <div className="min-h-4 text-xs">
        {delta ? (
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 whitespace-nowrap font-medium",
                delta.tone === "good" && "text-good-text",
                delta.tone === "bad" && "text-critical-text",
                delta.tone === "neutral" && "text-muted",
              )}
            >
              {delta.direction === "up" ? (
                <ArrowUpRight aria-hidden className="size-3.5" />
              ) : delta.direction === "down" ? (
                <ArrowDownRight aria-hidden className="size-3.5" />
              ) : (
                <Minus aria-hidden className="size-3.5" />
              )}
              <span className="sr-only">
                {delta.direction === "flat"
                  ? "Unchanged"
                  : delta.direction === "up"
                    ? "Up "
                    : "Down "}
                {delta.tone === "good" ? "(better) " : delta.tone === "bad" ? "(worse) " : ""}
              </span>
              {delta.text}
            </span>
            <span className="text-subtle">vs {kpi.comparedTo}</span>
          </span>
        ) : (
          <span className="text-subtle">No comparison yet</span>
        )}
      </div>
    </div>
  );
}
