import { describe, expect, it } from "vite-plus/test";
import { computeDelta } from "./delta";

describe("computeDelta", () => {
  it("computes relative percent for money and tones by direction", () => {
    expect(computeDelta("paise", 112, 100, "up")).toEqual({
      direction: "up",
      text: "12.0%",
      tone: "good",
    });
    expect(computeDelta("paise", 112, 100, "down")?.tone).toBe("bad");
    expect(computeDelta("paise", 80, 100, "down")?.tone).toBe("good");
  });
  it("uses percentage points and months for those units", () => {
    expect(computeDelta("percent", 7, -17.2, "up")?.text).toBe("24.2 pp");
    expect(computeDelta("months", 4.4, 4.6, "up")).toEqual({
      direction: "down",
      text: "0.2 mo",
      tone: "bad",
    });
  });
  it("measures against the absolute base so negative bases do not flip the sign", () => {
    expect(computeDelta("paise", 50, -100, "up")?.direction).toBe("up");
  });
  it("is null without a usable comparison, and flat when unchanged", () => {
    expect(computeDelta("paise", null, 1, "up")).toBeNull();
    expect(computeDelta("paise", 1, null, "up")).toBeNull();
    expect(computeDelta("paise", 5, 0, "up")).toBeNull();
    expect(computeDelta("count", 10, 10, "up")).toEqual({
      direction: "flat",
      text: "0.0%",
      tone: "neutral",
    });
  });
});
