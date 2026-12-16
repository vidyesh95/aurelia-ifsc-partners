import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Money } from "@/components/money";
import { StaticTable } from "@/components/static-table";
import { buttonVariants } from "@/components/ui/button";
import { getContributions } from "@/lib/data";
import { addDays, isValidDate } from "@aurelia/core";
import {
  firstParam,
  formatBp,
  formatDate,
  formatHours,
  fyOf,
  fyRange,
  monthEnd,
  todayIST,
} from "@/lib/format";

export const metadata = { title: "Contributions" };

type Row = Awaited<ReturnType<typeof getContributions>>["rows"][number];

type Preset = "month" | "30d" | "fy" | "custom";

export default async function ContributionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const today = todayIST();
  const preset = (["month", "30d", "fy", "custom"] as const).includes(
    firstParam(sp.range) as Preset,
  )
    ? (firstParam(sp.range) as Preset)
    : "fy";
  let range = fyRange(fyOf(today));
  if (preset === "month")
    range = { start: `${today.slice(0, 7)}-01`, end: monthEnd(today.slice(0, 7)) };
  if (preset === "30d") range = { start: addDays(today, -29), end: today };
  if (preset === "custom") {
    const s = firstParam(sp.start);
    const e = firstParam(sp.end);
    if (s && e && isValidDate(s) && isValidDate(e) && s <= e) range = { start: s, end: e };
  }
  const { rows, financeVisible } = await getContributions(range);
  const links: Array<[Preset, string]> = [
    ["month", "This month"],
    ["30d", "Last 30 days"],
    ["fy", "This financial year"],
  ];

  return (
    <>
      <PageHeader
        title="Contributions"
        description={`${formatDate(range.start)} to ${formatDate(range.end)}. Facts side by side; nothing here decides pay.`}
        actions={
          <Link href="/team" className={buttonVariants({ variant: "ghost" })}>
            Back to team
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {links.map(([id, label]) => (
          <Link
            key={id}
            href={`/contributions?range=${id}`}
            className={buttonVariants({
              variant: preset === id ? "secondary" : "ghost",
              size: "sm",
            })}
          >
            {label}
          </Link>
        ))}
        <form method="get" className="flex items-end gap-2">
          <input type="hidden" name="range" value="custom" />
          <label className="text-xs text-muted">
            From
            <input
              type="date"
              name="start"
              defaultValue={range.start}
              className="mt-1 block h-8 rounded-md border border-border-strong bg-surface px-2 text-sm text-fg"
            />
          </label>
          <label className="text-xs text-muted">
            To
            <input
              type="date"
              name="end"
              defaultValue={range.end}
              className="mt-1 block h-8 rounded-md border border-border-strong bg-surface px-2 text-sm text-fg"
            />
          </label>
          <button
            type="submit"
            className={buttonVariants({
              variant: preset === "custom" ? "secondary" : "ghost",
              size: "sm",
            })}
          >
            Apply
          </button>
        </form>
      </div>
      <StaticTable
        caption="Contributions per member"
        rows={rows}
        rowKey={(r) => r.memberId}
        columns={[
          { header: "Member", value: (r) => r.name, rowHeader: true },
          { header: "Hours", value: (r) => formatHours(r.hours), align: "right" },
          {
            header: "Tasks done",
            render: (r) => (
              <span
                title={Object.entries(r.tasksDone)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(", ")}
              >
                {r.tasksDoneTotal}{" "}
                <span className="text-xs text-muted">
                  (
                  {Object.entries(r.tasksDone)
                    .filter(([, v]) => v > 0)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(", ") || "none"}
                  )
                </span>
              </span>
            ),
            align: "right",
          },
          { header: "Content shipped", value: (r) => r.contentShipped, kind: "number" },
          ...(financeVisible
            ? [
                {
                  header: "Revenue attributed",
                  render: (r: Row) => <Money paise={r.revenueAttributed ?? 0} />,
                  align: "right" as const,
                },
                {
                  header: "Capital in",
                  render: (r: Row) => <Money paise={r.capitalIn ?? 0} />,
                  align: "right" as const,
                },
                {
                  header: "Reimbursable",
                  render: (r: Row) => <Money paise={r.reimbursableOutstanding ?? 0} />,
                  align: "right" as const,
                },
                {
                  header: "Profit share",
                  value: (r: Row) => formatBp(r.profitShareBp ?? 0),
                  align: "right" as const,
                },
              ]
            : []),
          {
            header: "Score (info only)",
            render: (r) => <span className="text-xs text-subtle">{r.weightedScore ?? "-"}</span>,
            align: "right",
          },
        ]}
      />
      <p className="mt-3 max-w-prose text-xs text-muted">
        {financeVisible
          ? "Profit share is as per the partnership agreement, not these figures. Revenue attributed splits each product's income across the content published for it, 70% creator and 30% editor. The score blends hours, tasks, content and revenue equally and is shown only for interest. It is a rough guide, not a measure of anyone's worth."
          : "Hours, tasks and content shipped, side by side. Money figures are visible to partners. The score blends hours, tasks and content equally and is shown only for interest. It is a rough guide, not a measure of anyone's worth."}
      </p>
    </>
  );
}
