import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: { href: string; label: string };
  className?: string;
}

/** An empty state that says what will live here and what to do next. */
export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center rounded-lg border border-border bg-surface px-6 py-14 text-center",
        className,
      )}
    >
      <span className="mb-4 flex size-10 items-center justify-center rounded-md bg-raised text-accent-text">
        <Icon aria-hidden className="size-5" />
      </span>
      <h2 className="text-lg font-semibold text-fg">{title}</h2>
      <p className="mt-1.5 max-w-prose text-sm text-muted">{description}</p>
      {action ? (
        <Link
          href={action.href}
          className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "mt-5")}
        >
          {action.label}
        </Link>
      ) : null}
    </div>
  );
}
