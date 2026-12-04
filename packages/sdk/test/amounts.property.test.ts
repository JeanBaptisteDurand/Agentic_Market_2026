/**
 * Property tests of token amounts (Circle USDC: 6 decimals, HBAR: 8): parsing and formatting
 * round-trip exactly as bigints, never through a float, and anything that is not a plain decimal
 * of at most 6 (8) places is refused instead of being rounded or read another way.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AmountError,
  HBAR_DECIMALS,
  USDC_DECIMALS,
  baseUnitsToBigInt,
  formatHbar,
  formatUnits,
  formatUsdc,
  isBaseUnits,
  parseHbar,
  parseUnits,
  parseUsdc,
  toBaseUnits,
  tryParseUnits,
} from "../src/amounts.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

/** Non-negative base units: small, around powers of ten, and far beyond 2^53 (where a float would round). */
const units = fc.oneof(
  fc.bigInt({ min: 0n, max: 10_000n }),
  fc.nat({ max: 30 }).chain((p) => fc.bigInt({ min: 0n, max: 3n }).map((d) => 10n ** BigInt(p) - 1n + d)),
  fc.bigInt({ min: 0n, max: 2n ** 256n }),
);
const digits = (min: number, max: number) => fc.string({ unit: fc.constantFrom(..."0123456789"), minLength: min, maxLength: max });

/** The exact value of a plain decimal, computed with strings only (the oracle). */
function exact(text: string, decimals: number): bigint {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(`${whole}${fraction.padEnd(decimals, "0")}`);
}

const kinds = [
  { name: "USDC", decimals: USDC_DECIMALS, parse: parseUsdc, format: formatUsdc },
  { name: "HBAR", decimals: HBAR_DECIMALS, parse: parseHbar, format: formatHbar },
] as const;

describe.each(kinds)("$name amounts (properties)", ({ decimals, parse, format }) => {
  it("format then parse gives back the same bigint, with any minimum of fraction digits", () => {
    fc.assert(
      fc.property(units, fc.nat({ max: 12 }), (n, minFractionDigits) => {
        const text = format(n, { minFractionDigits });
        expect(parse(text)).toBe(n);
        // and the text is the shortest one: no trailing zero beyond the minimum, no leading zero
        const fraction = text.split(".")[1] ?? "";
        expect(fraction.length).toBeLessThanOrEqual(Math.max(decimals, 0));
        if (fraction.length > Math.min(minFractionDigits, decimals)) expect(fraction.endsWith("0")).toBe(false);
        expect(/^(0|[1-9]\d*)(\.\d+)?$/.test(text)).toBe(true);
      }),
      { numRuns: runs(500) },
    );
  });

  it("parses every plain decimal of at most its places exactly (no float), and formats it back to the same number", () => {
    fc.assert(
      fc.property(digits(1, 40), fc.option(digits(1, decimals), { nil: undefined }), (whole, fraction) => {
        const text = fraction === undefined ? whole : `${whole}.${fraction}`;
        const value = parse(text);
        expect(value).toBe(exact(text, decimals));
        expect(parse(format(value))).toBe(value);
      }),
      { numRuns: runs(500) },
    );
  });

  it("refuses one fraction digit too many, even a zero (no silent rounding)", () => {
    fc.assert(
      fc.property(digits(1, 20), digits(decimals + 1, decimals + 6), (whole, fraction) => {
        expect(() => parse(`${whole}.${fraction}`)).toThrow(AmountError);
      }),
      { numRuns: runs(200) },
    );
  });

  it("refuses anything that is not a plain decimal: signs, exponents, spaces, separators, other digits, hex", () => {
    const pieces = fc.constantFrom(..."0123456789", ".", ".", "-", "+", "e", "E", " ", "\t", "\n", ",", "_", "x", "a", "١", "１", " ", "Infinity", "NaN", "0x", "1e6", "−");
    fc.assert(
      fc.property(fc.array(pieces, { maxLength: 12 }).map((p) => p.join("")), (text) => {
        const plain = new RegExp(`^[0-9]+(\\.[0-9]{1,${decimals}})?$`).test(text);
        if (plain) expect(parse(text)).toBe(exact(text, decimals));
        else expect(() => parse(text)).toThrow(AmountError);
        expect(tryParseUnits(text, decimals) === null).toBe(!plain);
      }),
      { numRuns: runs(1000) },
    );
  });
});

describe("parseUnits / formatUnits for any number of decimals (properties)", () => {
  it("round-trip for 0 to 36 decimals", () => {
    fc.assert(
      fc.property(units, fc.integer({ min: 0, max: 36 }), (n, decimals) => {
        expect(parseUnits(formatUnits(n, decimals), decimals)).toBe(n);
      }),
      { numRuns: runs(300) },
    );
  });

  it("formats a negative amount with a sign, as the opposite of the positive one", () => {
    fc.assert(
      fc.property(units.filter((n) => n > 0n), fc.integer({ min: 0, max: 18 }), (n, decimals) => {
        expect(formatUnits(-n, decimals)).toBe(`-${formatUnits(n, decimals)}`);
      }),
      { numRuns: runs(200) },
    );
  });
});

describe("base-units strings (the JSON form) (properties)", () => {
  it("round-trip, and refuse leading zeros, signs and decimals", () => {
    fc.assert(
      fc.property(units, (n) => {
        expect(baseUnitsToBigInt(toBaseUnits(n))).toBe(n);
        expect(isBaseUnits(toBaseUnits(n))).toBe(toBaseUnits(n).length <= 78);
        if (n > 0n) expect(() => baseUnitsToBigInt(`0${n}`)).toThrow(AmountError);
        expect(() => baseUnitsToBigInt(`-${n}`)).toThrow(AmountError);
        expect(() => baseUnitsToBigInt(`${n}.0`)).toThrow(AmountError);
        expect(() => toBaseUnits(-n - 1n)).toThrow(AmountError);
      }),
      { numRuns: runs(300) },
    );
  });
});
