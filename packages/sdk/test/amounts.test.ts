import { describe, expect, it } from "vitest";
import {
  AmountError,
  baseUnitsToBigInt,
  formatHbar,
  formatUnits,
  formatUsdc,
  isBaseUnits,
  parseHbar,
  parseUnits,
  parseUsdc,
  toBaseUnits,
} from "../src/amounts.ts";

describe("USDC amounts (6 decimals)", () => {
  it("parses the prices of the specs exactly", () => {
    expect(parseUsdc("0.20")).toBe(200_000n); // per-call cap (I11)
    expect(parseUsdc("1")).toBe(1_000_000n); // daily cap (I11)
    expect(parseUsdc("0.15")).toBe(150_000n); // credit pack, DeepSeek V4.1 Flash
    expect(parseUsdc("0.015")).toBe(15_000n); // single call
    expect(parseUsdc("0.000001")).toBe(1n);
    expect(parseUsdc("14")).toBe(14_000_000n);
  });

  it("refuses what is not a plain decimal, and never rounds", () => {
    for (const bad of ["", ".5", "1.", "-1", "+1", "1e3", "1,5", " 1", "0.0000001", "NaN", "0x10"]) {
      expect(() => parseUsdc(bad), bad).toThrow(AmountError);
    }
  });

  it("formats with trailing zeros dropped, or a minimum of fraction digits", () => {
    expect(formatUsdc(150_000n)).toBe("0.15");
    expect(formatUsdc(2_000_000n)).toBe("2");
    expect(formatUsdc(2_000_000n, { minFractionDigits: 2 })).toBe("2.00");
    expect(formatUsdc(500_000n, { minFractionDigits: 2 })).toBe("0.50");
    expect(formatUsdc(1n)).toBe("0.000001");
    expect(formatUsdc(0n)).toBe("0");
    expect(formatUsdc(-15_000n)).toBe("-0.015");
  });

  it("round-trips", () => {
    for (const v of ["0", "0.5", "123456789.123456", "0.000001", "7"]) expect(formatUsdc(parseUsdc(v))).toBe(v);
  });
});

describe("HBAR amounts (8 decimals, tinybars)", () => {
  it("parses and formats", () => {
    expect(parseHbar("25")).toBe(2_500_000_000n);
    expect(parseHbar("0.00000001")).toBe(1n);
    expect(formatHbar(500_000_000n)).toBe("5");
    expect(formatHbar(1n)).toBe("0.00000001");
  });
});

describe("generic units", () => {
  it("handles 0 and 18 decimals", () => {
    expect(parseUnits("42", 0)).toBe(42n);
    expect(() => parseUnits("4.2", 0)).toThrow(AmountError);
    expect(formatUnits(42n, 0)).toBe("42");
    expect(parseUnits("1.000000000000000001", 18)).toBe(1_000_000_000_000_000_001n);
  });

  it("refuses bad decimals", () => {
    expect(() => parseUnits("1", -1)).toThrow(AmountError);
    expect(() => formatUnits(1n, 1.5)).toThrow(AmountError);
  });
});

describe("JSON base-unit strings", () => {
  it("reads and writes canonical integer strings only", () => {
    expect(baseUnitsToBigInt("150000")).toBe(150_000n);
    expect(baseUnitsToBigInt("0")).toBe(0n);
    for (const bad of ["0150000", "-1", "1.5", "", " 1", "1e6"]) expect(() => baseUnitsToBigInt(bad), bad).toThrow(AmountError);
    expect(toBaseUnits(150_000n)).toBe("150000");
    expect(() => toBaseUnits(-1n)).toThrow(AmountError);
    expect(isBaseUnits("150000")).toBe(true);
    expect(isBaseUnits(150000)).toBe(false);
    expect(isBaseUnits("1".repeat(79))).toBe(false);
  });
});
