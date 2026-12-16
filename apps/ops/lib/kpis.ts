/**
 * Dashboard KPI tiles: which core KPI each tile shows, how it is displayed and which direction
 * is an improvement. Labels and tooltip text come from core's `KPI_DEFINITIONS`.
 */
import { KPI_DEFINITIONS, type Kpis } from "@aurelia/core";
import type { KpiDefinitionView, KpiId, KpiUnit } from "./types";

interface TileSpec {
  /** Key of the value in core `Kpis`. */
  core: keyof Kpis;
  /** Which comparison period this tile uses (see data.ts). */
  period: "month" | "year" | "snapshot";
  goodDirection: "up" | "down";
  /** Why the value can be null, shown on the "—" placeholder. */
  nullHint?: string;
}

export const KPI_TILES: Record<KpiId, TileSpec> = {
  revenue_mtd: { core: "revenueMtd", period: "month", goodDirection: "up" },
  expenses_mtd: { core: "expensesMtd", period: "month", goodDirection: "down" },
  net_mtd: { core: "netMtd", period: "month", goodDirection: "up" },
  revenue_fytd: { core: "revenueFytd", period: "year", goodDirection: "up" },
  net_fytd: { core: "netFytd", period: "year", goodDirection: "up" },
  margin: { core: "marginBpFytd", period: "year", goodDirection: "up" },
  cash: { core: "cash", period: "snapshot", goodDirection: "up" },
  runway: { core: "runwayMonths", period: "snapshot", goodDirection: "up" },
  mrr: { core: "mrr", period: "snapshot", goodDirection: "up" },
  active_subs: { core: "activeSubs", period: "snapshot", goodDirection: "up" },
  // Null whenever the last 30 days have no site-click data (clicks are the denominator).
  yt_to_paid: {
    core: "ytToPaidConversionBp",
    period: "snapshot",
    goodDirection: "up",
    nullHint: "Needs site-click data",
  },
};

const UNIT_MAP = {
  paise: "paise",
  bp: "percent",
  months: "months",
  count: "count",
  ratio: "count",
} as const;

export function kpiDefinition(id: KpiId): KpiDefinitionView {
  const spec = KPI_TILES[id];
  const def = KPI_DEFINITIONS.find((d) => d.id === spec.core);
  if (!def) throw new Error(`No core KPI definition for ${spec.core}`);
  const unit: KpiUnit = UNIT_MAP[def.unit];
  return {
    id,
    label: def.label,
    unit,
    description: def.description,
    ...(spec.nullHint ? { nullHint: spec.nullHint } : {}),
  };
}

/** Core value to display units: basis points become percent; everything else is unchanged. */
export function kpiDisplayValue(core: keyof Kpis, kpis: Kpis): number | null {
  const raw = kpis[core];
  if (raw === null || typeof raw !== "number") return null;
  const def = KPI_DEFINITIONS.find((d) => d.id === core);
  return def?.unit === "bp" ? raw / 100 : raw;
}
