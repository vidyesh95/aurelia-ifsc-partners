import { formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MoneyProps {
  /** Integer paise. */
  paise: number | null;
  /** "₹1.18 L" style. */
  compact?: boolean;
  /** Show "+" on positive amounts. */
  sign?: boolean;
  decimals?: 0 | 1 | 2;
  className?: string;
}

/** Renders integer paise with Indian grouping and tabular numerals. Null renders a dash. */
export function Money({ paise, compact, sign, decimals, className }: MoneyProps) {
  if (paise === null) {
    return (
      <span className={cn("text-subtle", className)} aria-label="No value">
        -
      </span>
    );
  }
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {formatINR(paise, { compact, sign, decimals })}
    </span>
  );
}
