"use client";

import { ChartColumn } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DataTable, type Column, type Row } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { ViewToggle, type ChartView } from "@/components/view-toggle";
import { formatINR, monthLong, monthShort } from "@/lib/format";
import type { TrendPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Twelve-month revenue, expenses and net on ONE axis (all rupees; never a second axis).
 * Revenue and expenses are bars (categorical slots 1 and 2); net is a line (slot 3) so the sign
 * is readable against the zero baseline. Marks and spacing follow the dataviz mark specs:
 * bars <= 24px with a 4px rounded data end, 2px line with 8px end-dots ringed in the surface
 * colour, hairline solid gridlines. Light-mode orange and aqua are under 3:1 on the surface, so
 * the net line is directly labelled at its last point, the legend names every series, and a
 * table view carries every value.
 */

const SERIES = [
  { key: "revenue", label: "Revenue", color: "var(--series-1)", mark: "bar" },
  { key: "expenses", label: "Expenses", color: "var(--series-2)", mark: "bar" },
  { key: "net", label: "Net", color: "var(--series-3)", mark: "line" },
] as const;

interface ChartRow {
  month: string;
  label: string;
  revenue: number | null;
  expenses: number | null;
  net: number | null;
}

const AXIS_TICK = { fill: "var(--chart-ink-2)", fontSize: 12 } as const;

function Legend() {
  return (
    <ul
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"
      aria-label="Legend"
    >
      {SERIES.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          {s.mark === "bar" ? (
            <span
              aria-hidden
              className="inline-block h-2 w-3 rounded-[2px]"
              style={{ background: s.color }}
            />
          ) : (
            <span aria-hidden className="relative inline-block h-2 w-4">
              <span
                className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full"
                style={{ background: s.color }}
              />
              <span
                className="absolute left-1/2 top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{ background: s.color }}
              />
            </span>
          )}
          {s.label}
        </li>
      ))}
    </ul>
  );
}

interface TooltipPayloadItem {
  payload?: ChartRow;
}

function TrendTooltip({ active, payload }: { active?: boolean; payload?: TooltipPayloadItem[] }) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return (
    <div className="min-w-44 rounded-md border border-border bg-surface px-3 py-2.5 shadow-pop">
      <div className="mb-1.5 text-xs font-medium text-muted">{monthLong(row.month)}</div>
      <ul className="space-y-1">
        {SERIES.map((s) => {
          const value = row[s.key];
          return (
            <li key={s.key} className="flex items-center justify-between gap-6 text-sm">
              <span className="inline-flex items-center gap-2 text-muted">
                <span
                  aria-hidden
                  className="inline-block h-0.5 w-3 rounded-full"
                  style={{ background: s.color }}
                />
                {s.label}
              </span>
              <span className="font-semibold tabular-nums text-fg">
                {value === null ? "-" : formatINR(value, { decimals: 0 })}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface TrendChartProps {
  data: TrendPoint[];
  fy: string;
  className?: string;
}

export function TrendChart({ data, fy, className }: TrendChartProps) {
  const [view, setView] = useState<ChartView>("chart");

  const rows = useMemo<ChartRow[]>(
    () => data.map((p) => ({ ...p, label: monthShort(p.month) })),
    [data],
  );
  const lastWithNet = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i]?.net !== null) return i;
    return -1;
  }, [rows]);
  const hasData = lastWithNet >= 0;

  const tableColumns: Column[] = [
    { key: "month", header: "Month", rowHeader: true, sortable: false },
    { key: "revenue", header: "Revenue", kind: "money", sortable: false },
    { key: "expenses", header: "Expenses", kind: "money", sortable: false },
    { key: "net", header: "Net", kind: "money", sign: true, sortable: false },
  ];
  const tableRows: Row[] = rows.map((r) => ({
    id: r.month,
    month: monthLong(r.month),
    revenue: r.revenue,
    expenses: r.expenses,
    net: r.net,
  }));

  const lastRow = hasData ? rows[lastWithNet] : undefined;
  const summary = lastRow
    ? `Monthly revenue, expenses and net for FY ${fy}. Latest month ${monthLong(lastRow.month)}: revenue ${formatINR(lastRow.revenue ?? 0, { compact: true })}, expenses ${formatINR(lastRow.expenses ?? 0, { compact: true })}, net ${formatINR(lastRow.net ?? 0, { compact: true })}.`
    : `No revenue or expense data for FY ${fy}.`;

  return (
    <section
      aria-label="Revenue, expenses and net by month"
      className={cn("rounded-lg border border-border bg-surface p-4", className)}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">Revenue, expenses and net</h2>
          <p className="text-xs text-muted">Monthly, FY {fy}. Net is revenue minus expenses.</p>
        </div>
        {hasData ? <ViewToggle value={view} onChange={setView} label="Trend view" /> : null}
      </div>

      {!hasData ? (
        <EmptyState
          icon={ChartColumn}
          title="No months to chart yet"
          description={`Revenue and expenses for FY ${fy} will appear here once entries are booked.`}
          className="border-0 py-10"
        />
      ) : view === "table" ? (
        <DataTable columns={tableColumns} rows={tableRows} caption={summary} />
      ) : (
        <>
          <Legend />
          <p className="sr-only">{summary}</p>
          <div className="mt-3 h-72 w-full" role="img" aria-label={summary}>
            <ResponsiveContainer
              width="100%"
              height="100%"
              initialDimension={{ width: 720, height: 288 }}
            >
              <ComposedChart
                data={rows}
                margin={{ top: 22, right: 12, bottom: 0, left: 0 }}
                barGap={2}
                barCategoryGap="30%"
              >
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeWidth={1} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: "var(--chart-axis)" }}
                  tick={AXIS_TICK}
                  tickMargin={8}
                />
                <YAxis
                  width={62}
                  tickLine={false}
                  axisLine={false}
                  tick={AXIS_TICK}
                  tickFormatter={(v: number) => formatINR(v, { compact: true })}
                />
                <ReferenceLine y={0} stroke="var(--chart-axis)" strokeWidth={1} />
                <Tooltip
                  content={<TrendTooltip />}
                  cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="revenue"
                  name="Revenue"
                  fill="var(--series-1)"
                  maxBarSize={24}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="expenses"
                  name="Expenses"
                  fill="var(--series-2)"
                  maxBarSize={24}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="net"
                  name="Net"
                  type="linear"
                  stroke="var(--series-3)"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  dot={{ r: 4, fill: "var(--series-3)", stroke: "var(--surface)", strokeWidth: 2 }}
                  activeDot={{
                    r: 5,
                    fill: "var(--series-3)",
                    stroke: "var(--surface)",
                    strokeWidth: 2,
                  }}
                  connectNulls={false}
                  isAnimationActive={false}
                  label={(props: {
                    x?: number | string;
                    y?: number | string;
                    index?: number;
                    value?: unknown;
                  }) => {
                    if (props.index !== lastWithNet || typeof props.value !== "number") {
                      return <g key={props.index} />;
                    }
                    // Future months leave room to the right of the last point; a full year does not.
                    const roomOnRight = lastWithNet < rows.length - 1;
                    return (
                      <text
                        key={props.index}
                        x={Number(props.x ?? 0) + (roomOnRight ? 12 : 0)}
                        y={Number(props.y ?? 0) + (roomOnRight ? 4 : -12)}
                        textAnchor={roomOnRight ? "start" : "end"}
                        fontSize={12}
                        fontWeight={600}
                        fill="var(--chart-ink)"
                      >
                        {`Net ${formatINR(props.value, { compact: true })}`}
                      </text>
                    );
                  }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </section>
  );
}
