import { describe, expect, it } from "vitest";
import { fitText, fmtAmount, fmtSignedAmount, textAmount } from "../src/format.ts";
import { compareTimestamps } from "../src/events.ts";
import { justBefore } from "../src/chain.ts";

describe("amounts", () => {
  it("writes exact amounts with at least 2 decimals", () => {
    expect(fmtAmount(2_000_000n, 6)).toBe("2.00");
    expect(fmtAmount(15_000n, 6)).toBe("0.015");
    expect(fmtAmount(2_412_000_000n, 8)).toBe("24.12");
    expect(fmtAmount(0n, 6)).toBe("0.00");
    expect(fmtSignedAmount(-15_000n, 6)).toBe("-0.015");
  });

  it("writes short amounts for sentences", () => {
    expect(textAmount(997_000_000n, 8)).toBe("9.97");
    expect(textAmount(997_123_456n, 8)).toBe("9.97");
    expect(textAmount(500_000n, 6)).toBe("0.50");
    expect(textAmount(15_000n, 6)).toBe("0.015");
    expect(textAmount(200_000_000n, 6)).toBe("200");
    expect(textAmount(2_000_000n, 6)).toBe("2.00");
    expect(textAmount(1n, 6)).toBe("0.000001");
  });
});

describe("texts", () => {
  it("cuts to the schema's length on a code point, with an ellipsis", () => {
    expect(fitText("short", 60)).toBe("short");
    const cut = fitText("x".repeat(70), 60);
    expect(cut.length).toBe(60);
    expect(cut.endsWith("…")).toBe(true);
    const emoji = fitText("😀".repeat(40), 61);
    expect(emoji.length).toBeLessThanOrEqual(61);
    expect(emoji.includes("\uD83D…")).toBe(false);
  });
});

describe("consensus timestamps", () => {
  it("compares exactly and steps one nanosecond back", () => {
    expect(compareTimestamps("1796374800.000000001", "1796374800.000000002")).toBe(-1);
    expect(compareTimestamps("1796374801.000000000", "1796374800.999999999")).toBe(1);
    expect(justBefore("1796374800.000000001")).toBe("1796374800.000000000");
    expect(justBefore("1796374800.000000000")).toBe("1796374799.999999999");
  });
});
