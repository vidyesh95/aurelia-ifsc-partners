"use client";

import { ChevronDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { cn } from "@/lib/utils";

interface FySelectorProps {
  options: string[];
  /** The FY used when the URL has no (or an invalid) `fy` param. */
  defaultFy: string;
}

/** Financial-year selector. The selection lives in the URL (`?fy=2026-27`) so views are linkable. */
export function FySelector({ options, defaultFy }: FySelectorProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const param = searchParams.get("fy");
  const current = param !== null && options.includes(param) ? param : defaultFy;

  function onChange(next: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("fy", next);
    startTransition(() => router.push(`${pathname}?${params.toString()}`));
  }

  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">Financial year</span>
      <select
        value={current}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "h-9 cursor-pointer appearance-none rounded-md border border-border-strong bg-surface py-0 pl-3 pr-8 text-sm font-medium text-fg transition-colors duration-150 hover:bg-raised",
          pending && "opacity-60",
        )}
      >
        {options.map((fy) => (
          <option key={fy} value={fy}>
            FY {fy}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-2.5 size-4 text-subtle"
      />
    </label>
  );
}
