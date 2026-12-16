/** Pure receipt helpers (key naming and validation); no Cloudflare bindings, so unit-testable. */
import { ServiceError } from "./errors";

export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

/** A receipt type recognised from the file's own bytes (never from the client's MIME type). */
export interface DetectedReceiptType {
  mime: "application/pdf" | "image/png" | "image/jpeg" | "image/webp" | "image/heic" | "image/heif";
  ext: "pdf" | "png" | "jpg" | "webp" | "heic" | "heif";
}

/** Bytes needed by `detectReceiptType`. */
export const RECEIPT_SNIFF_BYTES = 16;

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
const HEIF_BRANDS = new Set(["mif1", "msf1", "heif"]);

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/**
 * Identify a receipt from its magic bytes: PDF (`%PDF`), PNG, JPEG, WebP (`RIFF....WEBP`) and
 * HEIC/HEIF (ISO-BMFF `ftyp` box with a HEIC/HEIF brand). Null for anything else.
 */
export function detectReceiptType(bytes: Uint8Array): DetectedReceiptType | null {
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "%PDF") {
    return { mime: "application/pdf", ext: "pdf" };
  }
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12);
    if (HEIC_BRANDS.has(brand)) return { mime: "image/heic", ext: "heic" };
    if (HEIF_BRANDS.has(brand)) return { mime: "image/heif", ext: "heif" };
  }
  return null;
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "receipt";
  const cleaned = base
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|-+$/g, "")
    .slice(-80);
  return cleaned || "receipt";
}

/**
 * `receipts/<yyyy>/<mm>/<id>-<name>`. With `ext` (the detected type's extension) the name's own
 * extension is replaced, so the key never advertises a type the bytes do not have.
 */
export function receiptKeyFor(
  date: string,
  uploadId: string,
  filename: string,
  ext?: string,
): string {
  let name = sanitizeFilename(filename);
  if (ext) name = `${name.replace(/\.[A-Za-z0-9]{1,8}$/, "") || "receipt"}.${ext}`;
  return `receipts/${date.slice(0, 4)}/${date.slice(5, 7)}/${uploadId}-${name}`;
}

/**
 * Receipt key for the route's `[...key]` path segments, or null when a segment is not valid
 * percent-encoding or the key is not one we generate. Never throws (a bad `%` must be a 404).
 */
export function receiptKeyFromParts(parts: readonly string[]): string | null {
  let decoded: string[];
  try {
    decoded = parts.map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  const key = `receipts/${decoded.join("/")}`;
  return isValidReceiptKey(key) ? key : null;
}

/** Only keys we generate are ever served: fixed prefix, no traversal, sane characters. */
export function isValidReceiptKey(key: string): boolean {
  return (
    /^receipts\/\d{4}\/\d{2}\/[A-Za-z0-9._-]+$/.test(key) && !key.includes("..") && key.length < 200
  );
}

/**
 * Check size and, from the first bytes, the real type. The client-supplied `file.type` is never
 * trusted. Returns the detected type, which callers store as the object's content type.
 */
export async function validateReceipt(file: File): Promise<DetectedReceiptType> {
  if (file.size === 0)
    throw new ServiceError(400, "The receipt file is empty", { receipt: ["Empty file"] });
  if (file.size > RECEIPT_MAX_BYTES) {
    throw new ServiceError(400, "Receipts can be at most 10 MB", {
      receipt: ["Too large (max 10 MB)"],
    });
  }
  const head = new Uint8Array(await file.slice(0, RECEIPT_SNIFF_BYTES).arrayBuffer());
  const detected = detectReceiptType(head);
  if (!detected) {
    throw new ServiceError(400, "Attach an image (JPEG, PNG, WebP, HEIC) or a PDF", {
      receipt: ["Unsupported file type"],
    });
  }
  return detected;
}
