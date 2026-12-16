"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { NAV_ITEMS, isActive } from "./nav";

/** Primary navigation. Links carry the selected `fy` so the year sticks while moving around. */
export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const fy = useSearchParams().get("fy");
  const query = fy ? `?fy=${encodeURIComponent(fy)}` : "";

  return (
    <nav aria-label="Primary" className="flex flex-col gap-0.5">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link
            key={href}
            href={`${href}${query}`}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150",
              active ? "bg-raised font-medium text-fg" : "text-muted hover:bg-raised hover:text-fg",
            )}
          >
            <Icon aria-hidden className={cn("size-4", active && "text-accent-text")} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
