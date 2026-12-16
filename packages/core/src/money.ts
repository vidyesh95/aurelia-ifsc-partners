/**
 * Money primitives.
 *
 * Conventions (shared by every module in this package):
 * - Money is an integer number of paise (`Paise`). 1 rupee = 100 paise.
 *   Every value must satisfy `Number.isSafeInteger`.
 * - Rates and ratios are integer basis points (`bp`): 100 bp = 1%, 10_000 bp = 100%.
 * - Rounding: whenever a division or a rate multiplication produces a fraction of a
 *   paisa we round HALF AWAY FROM ZERO to the nearest paisa (2.5 -> 3, -2.5 -> -3).
 *   Intermediate products are computed with BigInt so large amounts never lose precision.
 */

/** Integer paise. Signed: negative values are refunds, losses, outflows, etc. */
export type Paise = number;

export const PAISE_PER_RUPEE = 100;
export const BP_DENOMINATOR = 10_000;

const LAKH_PAISE = 10_000_000; // 1,00,000 rupees
const CRORE_PAISE = 1_000_000_000; // 1,00,00,000 rupees

export function isPaise(value: unknown): value is Paise {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Throws unless `value` is a safe integer. Returns the value for chaining. */
export function assertPaise(value: number, label = "amount"): Paise {
  if (!isPaise(value)) {
    throw new RangeError(`${label} must be an integer number of paise, got ${String(value)}`);
  }
  return value;
}

function bigAbs(n: bigint): bigint {
  return n < 0n ? -n : n;
}

/** Integer division of bigints rounding half away from zero. `d` must be non-zero. */
function divRoundBig(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new RangeError("division by zero");
  const negative = n < 0n !== d < 0n;
  const an = bigAbs(n);
  const ad = bigAbs(d);
  const q = (an * 2n + ad) / (ad * 2n); // floor((an/ad) + 1/2)
  return negative ? -q : q;
}

function toSafeNumber(value: bigint, label: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`${label} overflows safe integer range`);
  return n;
}

/** round(n / d), half away from zero, exact for any safe integers. */
export function roundDiv(n: number, d: number): number {
  assertPaise(n, "numerator");
  assertPaise(d, "denominator");
  return toSafeNumber(divRoundBig(BigInt(n), BigInt(d)), "result");
}

/** round(a * b / d), half away from zero, with an exact BigInt intermediate. */
export function mulDivRound(a: number, b: number, d: number): number {
  assertPaise(a, "a");
  assertPaise(b, "b");
  assertPaise(d, "d");
  return toSafeNumber(divRoundBig(BigInt(a) * BigInt(b), BigInt(d)), "result");
}

/** Apply a basis-point rate to an amount: round(amount * rateBp / 10_000). */
export function applyBp(amount: Paise, rateBp: number): Paise {
  return mulDivRound(amount, rateBp, BP_DENOMINATOR);
}

/**
 * `part / whole` expressed in basis points, rounded half away from zero.
 * Returns `null` when `whole` is 0 (the ratio is undefined).
 */
export function percentBp(part: Paise, whole: Paise): number | null {
  if (whole === 0) return null;
  return mulDivRound(part, BP_DENOMINATOR, whole);
}

const RUPEE_STRING = /^(\d*)(?:\.(\d*))?$/;

/**
 * Parse a rupee amount into paise without any floating point arithmetic.
 *
 * Accepts: "11800", "11,800.5", "₹1,18,000.00", "-250", "-₹250", "₹-250", "+99", "Rs. 500",
 * ".5", and finite numbers (a number is first rendered with its shortest decimal string, so
 * `1180.5` -> 118050, while `0.1 + 0.2` is rejected because it has more than 2 decimals).
 *
 * Throws `RangeError` on: more than 2 decimal places, empty / non-numeric text, exponent
 * notation, non-finite numbers and results outside the safe integer range.
 */
export function parseRupees(input: string | number): Paise {
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new RangeError(`Invalid rupee amount: ${String(input)}`);
    text = String(input);
    if (/e/i.test(text)) throw new RangeError(`Invalid rupee amount: ${text}`);
  } else if (typeof input === "string") {
    text = input;
  } else {
    throw new RangeError("Invalid rupee amount: expected string or number");
  }

  let s = text.trim();
  let negative = false;
  let signSeen = false;
  // A single sign may appear before or after the currency symbol.
  const stripSign = (): void => {
    if (signSeen) return;
    if (s.startsWith("-") || s.startsWith("\u2212")) {
      negative = true;
      signSeen = true;
      s = s.slice(1).trimStart();
    } else if (s.startsWith("+")) {
      signSeen = true;
      s = s.slice(1).trimStart();
    }
  };
  stripSign();
  s = s.replace(/^(?:₹|rs\.?|inr)\s*/i, "");
  stripSign();
  s = s.replace(/,/g, "").replace(/\s+/g, "");

  const match = RUPEE_STRING.exec(s);
  const whole = match?.[1] ?? "";
  const frac = match?.[2] ?? "";
  if (!match || (whole === "" && frac === "")) {
    throw new RangeError(`Invalid rupee amount: "${text}"`);
  }
  if (frac.length > 2) {
    throw new RangeError(`Rupee amount has more than 2 decimal places: "${text}"`);
  }
  const paise = BigInt(whole === "" ? "0" : whole) * 100n + BigInt(frac.padEnd(2, "0"));
  const signed = negative ? -paise : paise;
  return toSafeNumber(signed, "amount");
}

/** Group an integer digit string Indian style: 1234567 -> "12,34,567". */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const parts: string[] = [];
  while (rest.length > 2) {
    parts.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest.length > 0) parts.unshift(rest);
  return `${parts.join(",")},${last3}`;
}

/** Format a whole number with Indian grouping: 1234567 -> "12,34,567" (negatives keep their sign). */
export function formatIndianInt(n: number): string {
  if (!Number.isSafeInteger(n)) throw new RangeError(`expected an integer, got ${String(n)}`);
  return `${n < 0 ? "-" : ""}${groupIndian(String(Math.abs(n)))}`;
}

export interface FormatINROptions {
  /** "₹1.18 L", "₹3.4 Cr", "₹950". Whole rupees below a lakh. `decimals` is ignored. */
  compact?: boolean;
  /** Prefix positive amounts with "+" (negatives always get "-"; zero gets no sign). */
  sign?: boolean;
  /** Decimal places for non-compact output: 0, 1 or 2 (default 2). Rounds half away from zero. */
  decimals?: 0 | 1 | 2;
}

function trimFraction(whole: string, frac: string): string {
  const trimmed = frac.replace(/0+$/, "");
  return trimmed === "" ? whole : `${whole}.${trimmed}`;
}

/**
 * Format paise as Indian-grouped rupees.
 * `formatINR(11800000)` -> "₹1,18,000.00"; `formatINR(-25000)` -> "-₹250.00".
 */
export function formatINR(paise: Paise, options: FormatINROptions = {}): string {
  assertPaise(paise, "amount");
  const { compact = false, sign = false, decimals = 2 } = options;
  const negative = paise < 0;
  const abs = BigInt(Math.abs(paise));

  let body: string;
  if (compact) {
    const wholeRupees = divRoundBig(abs, 100n);
    const hundredths = (unit: bigint): bigint => divRoundBig(abs * 100n, unit);
    const render = (value: bigint, suffix: string): string => {
      const s = value.toString().padStart(3, "0");
      return `₹${trimFraction(s.slice(0, -2), s.slice(-2))} ${suffix}`;
    };
    if (wholeRupees >= BigInt(CRORE_PAISE / 100)) {
      body = render(hundredths(BigInt(CRORE_PAISE)), "Cr");
    } else if (wholeRupees >= BigInt(LAKH_PAISE / 100)) {
      const v = hundredths(BigInt(LAKH_PAISE));
      // 99.996 L rounds to "100 L": promote to crores instead.
      body = v >= 10_000n ? render(hundredths(BigInt(CRORE_PAISE)), "Cr") : render(v, "L");
    } else {
      body = `₹${groupIndian(wholeRupees.toString())}`;
    }
  } else {
    const unit = BigInt(10 ** (2 - decimals));
    const rounded = divRoundBig(abs, unit) * unit; // paise, multiple of `unit`
    const rupees = (rounded / 100n).toString();
    const frac = (rounded % 100n).toString().padStart(2, "0").slice(0, decimals);
    body = `₹${groupIndian(rupees)}${decimals > 0 ? `.${frac}` : ""}`;
  }

  const isZero = paise === 0;
  const prefix = negative ? "-" : sign && !isZero ? "+" : "";
  return `${prefix}${body}`;
}

type SumArg = Paise | readonly Paise[];

/** Exact sum of paise values. Accepts numbers and/or arrays: `sum(a, b)` or `sum([a, b])`. */
export function sum(...values: SumArg[]): Paise {
  let total = 0;
  for (const v of values) {
    if (typeof v === "number") {
      total += assertPaise(v, "amount");
    } else {
      for (const item of v) total += assertPaise(item, "amount");
    }
    if (!Number.isSafeInteger(total)) throw new RangeError("sum overflows safe integer range");
  }
  return total;
}

/**
 * Split `total` paise across `weights` using the largest-remainder method, so the parts always
 * add up to exactly `total`.
 *
 * - Weights are non-negative integers (typically basis points summing to 10_000, but any
 *   positive total works). At least one weight must be > 0.
 * - Ties on the remainder are broken in favour of the lower index.
 * - Negative totals (e.g. a loss) are allocated by magnitude and negated, so the result is
 *   the mirror image of allocating the positive amount.
 */
export function allocate(total: Paise, weights: readonly number[]): Paise[] {
  assertPaise(total, "total");
  if (weights.length === 0) throw new RangeError("allocate needs at least one weight");
  let weightTotal = 0n;
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) {
      throw new RangeError(`weights must be non-negative integers, got ${String(w)}`);
    }
    weightTotal += BigInt(w);
  }
  if (weightTotal === 0n) throw new RangeError("at least one weight must be positive");

  const negative = total < 0;
  const magnitude = BigInt(Math.abs(total));
  const shares = weights.map((w) => {
    const product = magnitude * BigInt(w);
    return { floor: product / weightTotal, remainder: product % weightTotal };
  });
  let leftover = magnitude - shares.reduce((acc, s) => acc + s.floor, 0n);
  const order = shares
    .map((s, index) => ({ index, remainder: s.remainder }))
    .filter((s) => s.remainder > 0n)
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  const extra = Array.from({ length: weights.length }, () => 0n);
  for (const { index } of order) {
    if (leftover <= 0n) break;
    extra[index] = 1n;
    leftover -= 1n;
  }
  return shares.map((s, i) => {
    const part = toSafeNumber(s.floor + (extra[i] ?? 0n), "allocation");
    return negative ? -part : part;
  });
}
