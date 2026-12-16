import { KpiTile } from "@/components/kpi-tile";
import { kpiDefinition } from "@/lib/kpis";
import type { KpiId, KpiValue } from "@/lib/types";
import { cn } from "@/lib/utils";

interface KpiGroupProps {
  title: string;
  ids: KpiId[];
  kpis: KpiValue[];
  /** Tiles per row at the widest layout. */
  columns: 3 | 4;
}

/**
 * A labelled run of KPI tiles separated by shared hairlines (one container, not a card per tile).
 * Missing KPIs render as "no data" rather than disappearing, so the layout never shifts.
 */
export function KpiGroup({ title, ids, kpis, columns }: KpiGroupProps) {
  const byId = new Map(kpis.map((k) => [k.id, k]));
  return (
    <section aria-label={title}>
      <h2 className="eyebrow mb-2">{title}</h2>
      <div
        className={cn(
          "grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border",
          columns === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4",
        )}
      >
        {ids.map((id, index) => {
          const kpi = byId.get(id) ?? {
            id,
            value: null,
            previous: null,
            comparedTo: "-",
            goodDirection: "up" as const,
          };
          // An odd tile on a two-up row spans the full width so no grey cell shows through.
          const orphan = ids.length % 2 === 1 && index === ids.length - 1;
          return (
            <KpiTile
              key={id}
              definition={kpiDefinition(id)}
              kpi={kpi}
              className={cn(orphan && columns === 3 && "col-span-2 lg:col-span-1")}
            />
          );
        })}
      </div>
    </section>
  );
}
