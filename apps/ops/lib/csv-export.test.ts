import { describe, expect, it } from "vite-plus/test";
import { csvCell, csvRow, paiseToDecimal } from "./csv-export";

describe("csv export", () => {
  it("formats paise without floats", () => {
    expect(paiseToDecimal(1_180_000)).toBe("11800.00");
    expect(paiseToDecimal(5)).toBe("0.05");
    expect(paiseToDecimal(-250)).toBe("-2.50");
  });
  it("quotes and escapes", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
  });
  it("neutralises spreadsheet formulas in text but not numbers", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-cmd")).toBe("'-cmd");
    expect(csvRow(["a", { n: "-2.50" }])).toBe("a,-2.50\r\n");
  });
});
