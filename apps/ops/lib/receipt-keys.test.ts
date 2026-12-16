import { describe, expect, it } from "vite-plus/test";
import {
  detectReceiptType,
  isValidReceiptKey,
  receiptKeyFor,
  receiptKeyFromParts,
  sanitizeFilename,
  validateReceipt,
} from "./receipt-keys";

const bytes = (...b: number[]): Uint8Array<ArrayBuffer> => new Uint8Array(b);
const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const PDF = text("%PDF-1.7\n");
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46);
const WEBP = bytes(...text("RIFF"), 1, 2, 3, 4, ...text("WEBPVP8 "));
const heic = (brand: string) => bytes(0, 0, 0, 0x18, ...text("ftyp"), ...text(brand), 0, 0, 0, 0);

describe("receipt keys", () => {
  it("builds receipts/<yyyy>/<mm>/<id>-<name>", () => {
    expect(receiptKeyFor("2026-12-16", "abc", "bill.pdf")).toBe("receipts/2026/12/abc-bill.pdf");
  });
  it("sanitises path tricks", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("..\\x\\y.png")).toBe("y.png");
    expect(sanitizeFilename("???")).toBe("receipt");
  });
  it("only serves keys we generate", () => {
    expect(isValidReceiptKey("receipts/2026/12/abc-bill.pdf")).toBe(true);
    expect(isValidReceiptKey("receipts/2026/12/../../secret")).toBe(false);
    expect(isValidReceiptKey("other/2026/12/x")).toBe(false);
    expect(isValidReceiptKey("receipts/2026/12/a/b")).toBe(false);
  });
  it("replaces the extension with the detected one", () => {
    expect(receiptKeyFor("2026-12-16", "abc", "bill.pdf", "png")).toBe(
      "receipts/2026/12/abc-bill.png",
    );
    expect(receiptKeyFor("2026-12-16", "abc", "scan", "jpg")).toBe("receipts/2026/12/abc-scan.jpg");
  });
});

describe("receiptKeyFromParts", () => {
  it("decodes valid segments and returns the key", () => {
    expect(receiptKeyFromParts(["2026", "12", "abc-bill%2Dx.pdf"])).toBe(
      "receipts/2026/12/abc-bill-x.pdf",
    );
  });
  it("returns null (a 404) instead of throwing on malformed percent-encoding", () => {
    expect(() => receiptKeyFromParts(["2026", "12", "%E0%A4%A"])).not.toThrow();
    expect(receiptKeyFromParts(["2026", "12", "%E0%A4%A"])).toBeNull();
    expect(receiptKeyFromParts(["2026", "12", "%"])).toBeNull();
  });
  it("rejects traversal and foreign shapes", () => {
    expect(receiptKeyFromParts(["2026", "12", "..%2F..%2Fsecret"])).toBeNull();
    expect(receiptKeyFromParts(["x"])).toBeNull();
  });
});

describe("detectReceiptType (magic bytes)", () => {
  it("recognises PDF, PNG, JPEG, WebP and HEIC/HEIF", () => {
    expect(detectReceiptType(bytes(...PDF))).toEqual({ mime: "application/pdf", ext: "pdf" });
    expect(detectReceiptType(PNG)?.mime).toBe("image/png");
    expect(detectReceiptType(JPEG)?.mime).toBe("image/jpeg");
    expect(detectReceiptType(WEBP)?.mime).toBe("image/webp");
    expect(detectReceiptType(heic("heic"))).toEqual({ mime: "image/heic", ext: "heic" });
    expect(detectReceiptType(heic("mif1"))).toEqual({ mime: "image/heif", ext: "heif" });
  });
  it("rejects look-alikes and other files", () => {
    expect(detectReceiptType(bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WAVEfmt ")))).toBeNull();
    expect(detectReceiptType(heic("isom"))).toBeNull(); // MP4, not a photo
    expect(detectReceiptType(bytes(...text("MZ\x90\x00")))).toBeNull();
    expect(detectReceiptType(bytes(...text("<svg xmlns="), 0))).toBeNull();
    expect(detectReceiptType(bytes(...text("  %PDF")))).toBeNull(); // must start at byte 0
    expect(detectReceiptType(new Uint8Array())).toBeNull();
  });
});

describe("validateReceipt", () => {
  const file = (data: Uint8Array<ArrayBuffer>, name: string, type: string) =>
    new File([data], name, { type });

  it("accepts a real PDF and returns the detected type", async () => {
    const r = await validateReceipt(file(bytes(...PDF), "a.pdf", "application/pdf"));
    expect(r.mime).toBe("application/pdf");
  });
  it("ignores a lying client MIME type: an exe labelled image/png is rejected", async () => {
    await expect(
      validateReceipt(file(bytes(...text("MZ"), 0x90, 0), "a.png", "image/png")),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("ignores a wrong client MIME type for a genuine file: a PNG labelled pdf is a PNG", async () => {
    const r = await validateReceipt(file(PNG, "a.pdf", "application/pdf"));
    expect(r).toEqual({ mime: "image/png", ext: "png" });
  });
  it("accepts a file with no client type when the bytes are right", async () => {
    expect((await validateReceipt(file(JPEG, "x", ""))).mime).toBe("image/jpeg");
  });
  it("rejects empty and over-10-MB files", async () => {
    await expect(
      validateReceipt(new File([], "a.pdf", { type: "application/pdf" })),
    ).rejects.toThrow(/empty/);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PDF);
    await expect(validateReceipt(file(big, "a.pdf", "application/pdf"))).rejects.toThrow(/10 MB/);
  });
});
