import { CircleCheck, Info, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Severity } from "@/lib/types";
import { cn } from "@/lib/utils";

const CONFIG: Record<Severity, { label: string; icon: LucideIcon; className: string }> = {
  critical: {
    label: "Critical",
    icon: OctagonAlert,
    className: "bg-critical-soft text-critical-text",
  },
  warning: {
    label: "Warning",
    icon: TriangleAlert,
    className: "bg-warning-soft text-warning-text",
  },
  info: { label: "Info", icon: Info, className: "bg-info-soft text-info-text" },
  good: { label: "Good", icon: CircleCheck, className: "bg-good-soft text-good-text" },
};

/** Severity rank for sorting: critical first. */
export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
  good: 3,
};

/** Status colour is never alone: always an icon plus a text label. */
export function SeverityBadge({ severity, className }: { severity: Severity; className?: string }) {
  const { label, icon: Icon, className: tone } = CONFIG[severity];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium",
        tone,
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  );
}
