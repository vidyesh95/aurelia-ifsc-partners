import { Compass } from "lucide-react";
import { EmptyState } from "@/components/empty-state";

export default function NotFound() {
  return (
    <EmptyState
      icon={Compass}
      title="Page not found"
      description="That address does not exist in the dashboard."
      action={{ href: "/", label: "Back to dashboard" }}
    />
  );
}
