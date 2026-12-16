"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { IDLE } from "@/lib/action-state";
import { reverseEntryAction } from "./actions";

/** Two-step reverse: the first click asks, the second posts the reversing entry. */
export function ReverseButton({ entryId }: { entryId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(reverseEntryAction, IDLE);

  if (!confirming) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
        Reverse
      </Button>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="entryId" value={entryId} />
      <span className="text-xs text-muted">Post a reversing entry?</span>
      <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <legend className="sr-only">Date of the reversing entry</legend>
        <label className="flex items-center gap-1">
          <input type="radio" name="dateChoice" value="today" defaultChecked />
          Today
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="dateChoice" value="original" />
          Original entry date
        </label>
        <span className="basis-full text-muted">
          If the original falls in a GST period you have already filed, use today.
        </span>
      </fieldset>
      <Button type="submit" variant="primary" size="sm" disabled={pending}>
        {pending ? "Reversing" : "Confirm"}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-critical-text">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}
