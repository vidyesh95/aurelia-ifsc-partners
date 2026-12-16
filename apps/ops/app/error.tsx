"use client";

import { TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex flex-col items-center rounded-lg border border-border bg-surface px-6 py-14 text-center">
      <span className="mb-4 flex size-10 items-center justify-center rounded-md bg-critical-soft text-critical-text">
        <TriangleAlert aria-hidden className="size-5" />
      </span>
      <h1 className="text-lg font-semibold text-fg">Something went wrong</h1>
      <p className="mt-1.5 max-w-prose text-sm text-muted">
        This page could not be loaded. Try again; if it keeps failing, tell the team.
        {error.digest ? ` Reference: ${error.digest}.` : ""}
      </p>
      <Button className="mt-5" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
