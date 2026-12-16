"use client";

import { cn } from "@/lib/utils";

export type ChartView = "chart" | "table";

interface ViewToggleProps {
  value: ChartView;
  onChange: (value: ChartView) => void;
  /** Accessible name for the group, e.g. "Trend view". */
  label: string;
}

/** Chart | Table segmented control. The table is the accessible twin of every chart. */
export function ViewToggle({ value, onChange, label }: ViewToggleProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-md border border-border-strong bg-surface p-0.5 text-xs"
    >
      {(["chart", "table"] as const).map((view) => (
        <button
          key={view}
          type="button"
          aria-pressed={value === view}
          onClick={() => onChange(view)}
          className={cn(
            "h-6 cursor-pointer rounded-sm px-2.5 font-medium capitalize transition-colors duration-150",
            value === view ? "bg-raised text-fg" : "text-muted hover:text-fg",
          )}
        >
          {view}
        </button>
      ))}
    </div>
  );
}
