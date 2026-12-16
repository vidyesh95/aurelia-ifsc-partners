import { LockKeyhole } from "lucide-react";
import { EmptyState } from "@/components/empty-state";

/** Polite message for signed-in members whose role does not reach a page. */
export function NoAccess({ area, needs = "partners" }: { area: string; needs?: string }) {
  return (
    <EmptyState
      icon={LockKeyhole}
      title={`${area} is limited to ${needs}`}
      description={`Your account does not have access to ${area.toLowerCase()}. If you need it, ask an owner to change your role.`}
    />
  );
}
