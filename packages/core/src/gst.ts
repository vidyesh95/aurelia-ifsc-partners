/**
 * GST maths and reference data.
 *
 * All amounts are integer paise, all rates integer basis points (1800 = 18%). Rounding is half
 * away from zero to the nearest paisa (see money.ts).
 *
 * The tax is always derived as the difference to the total (inclusive case) or from the taxable
 * value (exclusive case), so `taxable + tax === total` holds exactly.
 */
import { applyBp, assertPaise, BP_DENOMINATOR, mulDivRound, type Paise } from "./money.ts";

/** Standard slabs after the September 2025 rate rationalisation. Any integer bp is still accepted. */
export const GST_RATES_BP = [0, 500, 1800, 4000] as const;
export type StandardGstRateBp = (typeof GST_RATES_BP)[number];

export type SupplyType = "intra" | "inter";

function assertRate(rateBp: number): void {
  if (!Number.isSafeInteger(rateBp) || rateBp < 0) {
    throw new RangeError(
      `GST rate must be a non-negative integer in basis points, got ${String(rateBp)}`,
    );
  }
}

/** Split a GST-inclusive total: 1_180_000 paise at 1800 bp -> taxable 1_000_000, tax 180_000. */
export function fromInclusive(total: Paise, rateBp: number): { taxable: Paise; tax: Paise } {
  assertPaise(total, "total");
  assertRate(rateBp);
  const taxable = mulDivRound(total, BP_DENOMINATOR, BP_DENOMINATOR + rateBp);
  return { taxable, tax: total - taxable };
}

/** Add GST on top of a taxable value. */
export function fromExclusive(taxable: Paise, rateBp: number): { total: Paise; tax: Paise } {
  assertPaise(taxable, "taxable");
  assertRate(rateBp);
  const tax = applyBp(taxable, rateBp);
  return { total: taxable + tax, tax };
}

export interface GstSplit {
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
}

/**
 * Split a tax amount into heads. Intra-state: CGST + SGST halves, the odd paisa goes to CGST.
 * Inter-state: everything is IGST. (UTGST for union territories without a legislature is not
 * modelled.)
 */
export function split(tax: Paise, supply: SupplyType): GstSplit {
  assertPaise(tax, "tax");
  if (supply === "inter") return { cgst: 0, sgst: 0, igst: tax };
  const sgst = Math.trunc(tax / 2);
  return { cgst: tax - sgst, sgst, igst: 0 };
}

/** GST state / UT codes 01-38 (25 is the legacy Daman & Diu code, merged into 26 in 2020). */
export const GST_STATE_CODES: Readonly<Record<string, string>> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Daman and Diu (legacy)",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "28": "Andhra Pradesh (before 2014 split)",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

export const GST_STATES: ReadonlyArray<{ code: string; name: string }> = Object.entries(
  GST_STATE_CODES,
).map(([code, name]) => ({ code, name }));

/** Normalise "7" / "07" -> "07" and validate against the state table. Throws on unknown codes. */
export function normalizeStateCode(code: string): string {
  const padded = code.trim().padStart(2, "0");
  if (!(padded in GST_STATE_CODES)) throw new RangeError(`Unknown GST state code: "${code}"`);
  return padded;
}

/** Same state -> intra-state supply (CGST+SGST); different state -> inter-state (IGST). */
export function supplyType(homeStateCode: string, placeOfSupplyStateCode: string): SupplyType {
  return normalizeStateCode(homeStateCode) === normalizeStateCode(placeOfSupplyStateCode)
    ? "intra"
    : "inter";
}
