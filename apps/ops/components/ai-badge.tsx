import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

/** Marks anything proposed by an AI (Workers AI digest or Claude Code), never by a person. */
export function AiBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-border bg-raised px-2 py-0.5 text-[11px] font-medium text-muted",
        className,
      )}
    >
      <Sparkles aria-hidden className="size-3" />
      AI-suggested
    </span>
  );
}
