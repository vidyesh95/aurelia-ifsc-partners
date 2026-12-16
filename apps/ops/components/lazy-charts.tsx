"use client";

/**
 * Charts render on the client only. Server-side SVG rendering of Recharts costs more CPU than
 * the Workers free plan allows per request (10 ms), so the server sends a same-size skeleton
 * and the browser loads and draws the chart.
 */
import dynamic from "next/dynamic";
import type { CategoryTotal, TrendPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

function ChartSkeleton({ label, className }: { label: string; className?: string }) {
  return (
    <section
      aria-label={label}
      aria-busy="true"
      className={cn("min-h-[25rem] rounded-lg border border-border bg-surface p-4", className)}
    >
      <div className="h-4 w-40 animate-pulse rounded bg-border" />
      <div className="mt-2 h-3 w-56 animate-pulse rounded bg-border" />
      <div className="mt-6 h-72 animate-pulse rounded bg-border/50" />
    </section>
  );
}

const TrendChartClient = dynamic(
  () => import("@/components/trend-chart").then((m) => m.TrendChart),
  { ssr: false, loading: () => <ChartSkeleton label="Revenue, expenses and net" /> },
);

const CategoryBarsClient = dynamic(
  () => import("@/components/category-bars").then((m) => m.CategoryBars),
  { ssr: false, loading: () => <ChartSkeleton label="Expenses by group" /> },
);

export function LazyTrendChart(props: { data: TrendPoint[]; fy: string; className?: string }) {
  return <TrendChartClient {...props} />;
}

export function LazyCategoryBars(props: {
  data: CategoryTotal[];
  title?: string;
  subtitle?: string;
  className?: string;
}) {
  return <CategoryBarsClient {...props} />;
}
