"use client";

import { X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";

const SheetCtx = createContext<() => void>(() => {});

/** Close the enclosing sheet (no-op outside one). */
export function useSheetClose(): () => void {
  return useContext(SheetCtx);
}

interface SheetProps {
  /** Text of the button that opens the sheet. */
  trigger: ReactNode;
  triggerVariant?: ButtonProps["variant"];
  triggerSize?: ButtonProps["size"];
  title: string;
  description?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}

/**
 * A right-hand panel on the native <dialog> element: focus is trapped, Escape closes it and the
 * rest of the page is inert while it is open. Content mounts only while open.
 */
export function Sheet({
  trigger,
  triggerVariant = "secondary",
  triggerSize = "md",
  title,
  description,
  children,
  defaultOpen = false,
}: SheetProps) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <>
      <Button variant={triggerVariant} size={triggerSize} onClick={() => setOpen(true)}>
        {trigger}
      </Button>
      <dialog
        ref={ref}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === ref.current) setOpen(false);
        }}
        aria-label={title}
        className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-md border-l border-border bg-surface p-0 text-fg backdrop:bg-black/40"
      >
        {open ? (
          <SheetCtx.Provider value={() => setOpen(false)}>
            <div className="flex h-full flex-col">
              <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
                <div>
                  <h2 className="text-lg font-semibold">{title}</h2>
                  {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Close"
                  onClick={() => setOpen(false)}
                >
                  <X aria-hidden />
                </Button>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            </div>
          </SheetCtx.Provider>
        ) : null}
      </dialog>
    </>
  );
}
