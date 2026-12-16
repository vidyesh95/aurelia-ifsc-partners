"use client";

import { FlaskConical, Menu, ShieldAlert, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Brand } from "./brand";
import { FySelector } from "./fy-selector";
import { SidebarNav } from "./sidebar-nav";
import { ThemeToggle } from "./theme-toggle";

interface AppShellProps {
  viewer: { name: string; role: string; isDevBypass: boolean };
  fyOptions: string[];
  defaultFy: string;
  /** "fixture" shows a Sample data chip. */
  dataSource: "fixture" | "d1";
  children: ReactNode;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    (parts[0]?.[0] ?? "?") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")
  ).toUpperCase();
}

function Chip({ icon: Icon, children }: { icon: typeof FlaskConical; children: ReactNode }) {
  return (
    <span className="hidden items-center gap-1 rounded-sm bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning-text sm:inline-flex">
      <Icon aria-hidden className="size-3.5" />
      {children}
    </span>
  );
}

export function AppShell({ viewer, fyOptions, defaultFy, dataSource, children }: AppShellProps) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  // Close the drawer after navigating.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Drawer behaviour: Escape closes, focus is contained, background scroll is locked.
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () =>
      Array.from(drawer.current?.querySelectorAll<HTMLElement>("a[href], button") ?? []);
    focusable()[0]?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        menuButton.current?.focus();
      } else if (event.key === "Tab") {
        const items = focusable();
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-fg"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="hidden border-r border-border bg-sidebar lg:block">
        <div className="sticky top-0 flex h-dvh flex-col gap-6 px-3 py-4">
          <div className="px-1.5">
            <Brand />
          </div>
          <Suspense fallback={null}>
            <SidebarNav />
          </Suspense>
          <p className="mt-auto px-2 text-2xs leading-relaxed text-subtle">
            Internal tool for the founders. Figures are INR, financial year April to March.
          </p>
        </div>
      </aside>

      {/* Mobile drawer */}
      {open ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            tabIndex={-1}
            onClick={() => {
              close();
              menuButton.current?.focus();
            }}
            className="absolute inset-0 cursor-default bg-black/50"
          />
          <div
            ref={drawer}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-64 max-w-[85vw] flex-col gap-6 border-r border-border bg-sidebar px-3 py-4"
          >
            <div className="flex items-center justify-between px-1.5">
              <Brand />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close navigation"
                onClick={() => {
                  close();
                  menuButton.current?.focus();
                }}
              >
                <X aria-hidden />
              </Button>
            </div>
            <Suspense fallback={null}>
              <SidebarNav onNavigate={close} />
            </Suspense>
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-bg px-3 sm:px-6">
          <Button
            ref={menuButton}
            variant="ghost"
            size="icon"
            className="lg:hidden"
            aria-label="Open navigation"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Menu aria-hidden />
          </Button>
          <div className="lg:hidden">
            <span
              aria-hidden
              className="flex size-7 items-center justify-center rounded-md bg-accent text-xs font-bold text-accent-fg"
            >
              Au
            </span>
          </div>

          <Suspense fallback={<div className="h-9 w-32" />}>
            <FySelector options={fyOptions} defaultFy={defaultFy} />
          </Suspense>

          <div className="ml-auto flex items-center gap-2">
            {dataSource === "fixture" ? <Chip icon={FlaskConical}>Sample data</Chip> : null}
            {viewer.isDevBypass ? <Chip icon={ShieldAlert}>Dev auth bypass</Chip> : null}
            <ThemeToggle />
            <div
              className="flex items-center gap-2.5 pl-1"
              title={`${viewer.name} (${viewer.role})`}
            >
              <span
                aria-hidden
                className="flex size-8 items-center justify-center rounded-full bg-raised text-xs font-semibold text-fg"
              >
                {initials(viewer.name)}
              </span>
              <div className="hidden leading-tight sm:block">
                <div className="text-sm font-medium text-fg">{viewer.name}</div>
                <div className="text-xs capitalize text-subtle">{viewer.role}</div>
              </div>
              <span className="sr-only sm:hidden">
                {viewer.name}, {viewer.role}
              </span>
            </div>
          </div>
        </header>

        <main id="main" className="mx-auto w-full max-w-[1400px] flex-1 px-3 py-6 sm:px-6 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
