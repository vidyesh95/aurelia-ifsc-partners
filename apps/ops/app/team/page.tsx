import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Sheet } from "@/components/sheet";
import { StaticTable } from "@/components/static-table";
import { buttonVariants } from "@/components/ui/button";
import { getViewer } from "@/lib/auth";
import { hasRole } from "@/lib/auth-core";
import { getTeamMembers } from "@/lib/data";
import { formatBp, formatDate } from "@/lib/format";
import { MemberForm, ProfitSharesForm } from "./forms";

export const metadata = { title: "Team" };

export default async function TeamPage() {
  const [members, viewer] = await Promise.all([getTeamMembers(true), getViewer()]);
  const isOwner = viewer?.role === "owner";
  const showShares = viewer !== null && hasRole(viewer.role, "partner");
  const active = members.filter((m) => m.active);
  const total = active.reduce((a, m) => a + (m.profitShareBp ?? 0), 0);
  return (
    <>
      <PageHeader
        title="Team"
        description="Who is on the team and how profit is shared under the partnership agreement."
        actions={
          <div className="flex gap-2">
            <Link href="/contributions" className={buttonVariants({ variant: "secondary" })}>
              Contributions
            </Link>
            {isOwner ? (
              <>
                <Sheet
                  trigger="Profit shares"
                  title="Edit profit shares"
                  description="Per the partnership agreement."
                >
                  <ProfitSharesForm members={active} />
                </Sheet>
                <Sheet trigger="Add member" triggerVariant="primary" title="Add member">
                  <MemberForm />
                </Sheet>
              </>
            ) : null}
          </div>
        }
      />
      <StaticTable
        caption="Team members"
        rows={members}
        rowKey={(m) => m.id}
        columns={[
          {
            header: "Name",
            value: (m) => (m.active ? m.name : `${m.name} (inactive)`),
            rowHeader: true,
          },
          { header: "Role", value: (m) => m.role },
          { header: "Type", value: (m) => m.type, hideOnMobile: true },
          {
            header: "Joined",
            value: (m) => (m.joinedOn ? formatDate(m.joinedOn) : null),
            hideOnMobile: true,
            nowrap: true,
          },
          ...(showShares
            ? [
                {
                  header: "Profit share",
                  value: (m: (typeof members)[number]) => (m.active ? m.profitShareBp : null),
                  kind: "bp" as const,
                },
              ]
            : []),
          ...(isOwner
            ? [
                {
                  header: "",
                  render: (m: (typeof members)[number]) => (
                    <Sheet
                      trigger="Edit"
                      triggerVariant="ghost"
                      triggerSize="sm"
                      title={`Edit ${m.name}`}
                    >
                      <MemberForm member={{ ...m }} />
                    </Sheet>
                  ),
                },
              ]
            : []),
        ]}
      />
      {showShares ? (
        <p className="mt-3 text-xs text-muted">
          Profit shares as per the partnership agreement. Active shares total {formatBp(total)}.
        </p>
      ) : null}
    </>
  );
}
