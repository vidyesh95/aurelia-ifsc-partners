import { Clapperboard } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Sheet } from "@/components/sheet";
import { StaticTable } from "@/components/static-table";
import { getViewer } from "@/lib/auth";
import { hasRole } from "@/lib/auth-core";
import { canEditContent } from "@/lib/permissions";
import { getContentList } from "@/lib/data";
import { formatCount } from "@/lib/format";
import { ContentForm } from "./forms";
import { STATUSES } from "./options";

export const metadata = { title: "Content" };

const STAGE_LABEL = Object.fromEntries(STATUSES.map((s) => [s.value, s.label]));

export default async function ContentPage() {
  const [{ rows, members, products }, viewer] = await Promise.all([getContentList(), getViewer()]);
  const canWrite = viewer ? hasRole(viewer.role, "member") : false;
  const names = new Map(members.map((m) => [m.id, m.name]));
  const counts = STATUSES.map((s) => ({
    ...s,
    n: rows.filter((r) => r.status === s.value).length,
  }));

  return (
    <>
      <PageHeader
        title="Content"
        description="Videos and premium lessons from idea to published, with the last 30 days of results."
        actions={
          canWrite ? (
            <Sheet trigger="Add content" triggerVariant="primary" title="Add content">
              <ContentForm members={members} products={products} />
            </Sheet>
          ) : null
        }
      />
      <ol className="mb-5 flex flex-wrap gap-2" aria-label="Pipeline">
        {counts.map((c, i) => (
          <li
            key={c.value}
            className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-sm"
          >
            <span className="text-muted">{i + 1}.</span>
            <span>{c.label}</span>
            <span className="figure font-medium">{c.n}</span>
          </li>
        ))}
      </ol>
      {rows.length === 0 ? (
        <EmptyState
          icon={Clapperboard}
          title="No content yet"
          description="Add your first video or lesson to track it from idea to published."
        />
      ) : (
        <StaticTable
          caption="Content with last 30 days of views and clicks"
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            { header: "Title", value: (r) => r.title, rowHeader: true },
            { header: "Stage", value: (r) => STAGE_LABEL[r.status] ?? r.status, nowrap: true },
            {
              header: "Access",
              value: (r) => (r.kind === "premium" ? "Premium" : "Free"),
              hideOnMobile: true,
            },
            {
              header: "Creator",
              value: (r) => (r.creatorId ? (names.get(r.creatorId) ?? null) : null),
              hideOnMobile: true,
            },
            {
              header: "Editor",
              value: (r) => (r.editorId ? (names.get(r.editorId) ?? null) : null),
              hideOnMobile: true,
            },
            { header: "Views (30d)", value: (r) => r.views, kind: "number" },
            {
              header: "Site clicks (30d)",
              value: (r) => r.siteClicks,
              kind: "number",
              hideOnMobile: true,
            },
            {
              header: "CTR",
              value: (r) => (r.views > 0 ? Math.round((r.siteClicks / r.views) * 10000) : null),
              kind: "bp",
              hideOnMobile: true,
            },
            ...(canWrite
              ? [
                  {
                    header: "",
                    render: (r: (typeof rows)[number]) =>
                      viewer && canEditContent(viewer, r) ? (
                        <Sheet
                          trigger="Edit"
                          triggerVariant="ghost"
                          triggerSize="sm"
                          title="Edit content"
                        >
                          <ContentForm
                            item={{ ...r, publishedAt: r.publishedAt }}
                            members={members}
                            products={products}
                            lockAssignments={!hasRole(viewer.role, "partner")}
                          />
                        </Sheet>
                      ) : null,
                  },
                ]
              : []),
          ]}
        />
      )}
      <p className="mt-3 text-xs text-muted">
        CTR is site clicks divided by views. {formatCount(rows.length)} items.
      </p>
    </>
  );
}
