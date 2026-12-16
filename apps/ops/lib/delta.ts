import type { KpiUnit } from "./types";

export type DeltaDirection = "up" | "down" | "flat";
export type DeltaTone = "good" | "bad" | "neutral";

export interface Delta {
  direction: DeltaDirection;
  /** Magnitude text without a sign, e.g. "12.4%", "3.1 pp", "0.2 mo". */
  text: string;
  tone: DeltaTone;
}

/**
 * Change of `value` against `previous`, expressed in the unit's natural terms:
 * relative percent for money and counts, percentage points for percents, months for runway.
 * Tone is direction x whether up is good, so a falling expense is "good".
 * Returns null when either side is missing or the base is zero.
 */
export function computeDelta(
  unit: KpiUnit,
  value: number | null,
  previous: number | null,
  goodDirection: "up" | "down",
): Delta | null {
  if (value === null || previous === null) return null;

  let change: number;
  let suffix: string;
  if (unit === "percent") {
    change = value - previous;
    suffix = " pp";
  } else if (unit === "months") {
    change = value - previous;
    suffix = " mo";
  } else {
    if (previous === 0) return null;
    change = ((value - previous) / Math.abs(previous)) * 100;
    suffix = "%";
  }

  const magnitude = Math.abs(change);
  const direction: DeltaDirection = magnitude < 0.05 ? "flat" : change > 0 ? "up" : "down";
  const tone: DeltaTone =
    direction === "flat" ? "neutral" : direction === goodDirection ? "good" : "bad";
  return { direction, text: `${magnitude.toFixed(1)}${suffix}`, tone };
}
