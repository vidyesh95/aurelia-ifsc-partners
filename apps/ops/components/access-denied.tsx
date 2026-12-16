import { LockKeyhole } from "lucide-react";

/**
 * Shown instead of the app shell when the request has no valid, active member behind it.
 * Deliberately reveals nothing about why (missing token, unmapped identity, inactive member).
 */
export function AccessDenied() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <span className="mx-auto mb-4 flex size-10 items-center justify-center rounded-md bg-raised text-accent-text">
          <LockKeyhole aria-hidden className="size-5" />
        </span>
        <h1 className="text-xl font-semibold text-fg">Access denied</h1>
        <p className="mt-2 text-sm text-muted">
          This dashboard is for Aurelia founders and invited members. Sign in through Cloudflare
          Access with your member email, or ask an owner to add you.
        </p>
      </div>
    </main>
  );
}
