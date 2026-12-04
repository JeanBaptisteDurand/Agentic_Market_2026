/** Red team goal 2, S1: a token the product does not know is never named by a symbol alone. */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.ts";
import { KNOWN_TOKENS, KNOWN_TOKEN_IDS, USDC_TOKEN_IDS, knownToken, tokenAmountText, tokenAmountTextInRow, tokenAmountsInRow, tokenUnit } from "../src/tokens.ts";

const ODD = "0.0.7777777";

describe("the tokens the product knows", () => {
  it("are Circle's USDC, SaucerSwap's test USDC and WHBAR, with their decimals", () => {
    expect([...KNOWN_TOKEN_IDS].sort()).toEqual(["0.0.15058", "0.0.429274", "0.0.5449"]);
    expect([...USDC_TOKEN_IDS].sort()).toEqual(["0.0.429274", "0.0.5449"]);
    expect(knownToken("0.0.5449")).toMatchObject({ symbol: "USDC", label: "USDC (SaucerSwap)", decimals: 6 });
    expect(knownToken("0.0.429274")).toMatchObject({ symbol: "USDC", label: "USDC", decimals: 6 });
    expect(knownToken("0.0.15058")).toMatchObject({ symbol: "WHBAR", decimals: 8 });
    expect(knownToken(ODD)).toBeNull();
    expect(knownToken(null)).toBeNull();
    expect(knownToken("constructor")).toBeNull();
    expect(KNOWN_TOKENS).toHaveLength(3);
  });

  it("are exported by the sdk's index", () => {
    expect(sdk.tokenUnit).toBe(tokenUnit);
    expect(sdk.tokenAmountText).toBe(tokenAmountText);
    expect(sdk.KNOWN_TOKEN_IDS).toBe(KNOWN_TOKEN_IDS);
  });
});

describe("tokenUnit", () => {
  it("the product's symbol alone for its tokens, symbol and id for any other, the id once when the symbol is it or missing", () => {
    expect(tokenUnit("0.0.5449", "USDC")).toBe("USDC");
    expect(tokenUnit("0.0.429274", "USDC")).toBe("USDC");
    expect(tokenUnit("0.0.15058", "WHBAR")).toBe("WHBAR");
    expect(tokenUnit(ODD, "UCSD")).toBe(`UCSD (${ODD})`);
    expect(tokenUnit(ODD, "USDC")).toBe(`USDC (${ODD})`);
    expect(tokenUnit(ODD, ODD)).toBe(ODD);
    expect(tokenUnit(ODD, "")).toBe(ODD);
    expect(tokenUnit(ODD, null)).toBe(ODD);
    expect(tokenUnit(undefined, "UCSD")).toBe("UCSD (token id not given)");
    expect(tokenUnit("", "USDC")).toBe("USDC (token id not given)");
    expect(tokenUnit(null, "")).toBe("token (token id not given)");
  });

  it("a known id is named by the product's symbol, not by the one that came with it", () => {
    expect(tokenUnit("0.0.5449", "UCSD")).toBe("USDC");
    expect(tokenUnit("0.0.15058", "")).toBe("WHBAR");
  });

  it("property: for any other id and any symbol, the label holds the id, or says none was given", () => {
    fc.assert(
      fc.property(fc.option(fc.stringMatching(/^0\.0\.[1-9][0-9]{0,8}$/), { nil: undefined }), fc.string({ maxLength: 24 }), (id, symbol) => {
        const label = tokenUnit(id, symbol);
        if (id === undefined) expect(label.endsWith("(token id not given)")).toBe(true);
        else if (KNOWN_TOKEN_IDS.has(id)) expect(label).toBe(knownToken(id)!.symbol);
        else expect(label.includes(id)).toBe(true);
      }),
    );
  });
});

describe("tokenAmountsInRow / tokenAmountTextInRow (rows cut at their end)", () => {
  it("names a known token after the amounts, and puts any other token's id in brackets before them", () => {
    expect(tokenAmountsInRow("0.50 / 2.00", "0.0.5449")).toBe("0.50 / 2.00 USDC");
    expect(tokenAmountsInRow("0.50 / 2.00", "0.0.15058")).toBe("0.50 / 2.00 WHBAR");
    expect(tokenAmountsInRow("0.50 / 2.00", ODD)).toBe(`[${ODD}] 0.50 / 2.00`);
    expect(tokenAmountsInRow("0.50", undefined)).toBe("[token id not given] 0.50");
    expect(tokenAmountsInRow("0.50", "")).toBe("[token id not given] 0.50");
    expect(tokenAmountTextInRow(1_500_000n, "0.0.5449", { minFractionDigits: 2 })).toBe("1.50 USDC");
    expect(tokenAmountTextInRow(1_500_000n, ODD)).toBe(`[${ODD}] 1500000 base units`);
    expect(tokenAmountTextInRow(1_500_000n, null)).toBe("[token id not given] 1500000 base units");
  });

  it("a cut row never shows an unknown token as a known one: a long amount cannot reach the id", () => {
    // 0.0.54491 shares its first 8 characters with SaucerSwap's USDC 0.0.5449.
    const lookAlikeId = "0.0.54491";
    const row = `Approve? ${tokenAmountTextInRow(10n ** 40n, lookAlikeId)} (request 9)`;
    expect(row.startsWith(`Approve? [${lookAlikeId}] `)).toBe(true);
    for (let cut = 1; cut <= row.length; cut++) {
      const shown = row.slice(0, cut);
      expect(shown.endsWith(" USDC")).toBe(false);
      // Any amount that is shown comes after the full id.
      if (/\d{2,} base/.test(shown)) expect(shown).toContain(`[${lookAlikeId}]`);
    }
  });
});

describe("tokenAmountText", () => {
  it("scales a known token by its decimals; another token stays in base units with its id", () => {
    expect(tokenAmountText(1_500_000n, "0.0.5449")).toBe("1.5 USDC");
    expect(tokenAmountText(1_500_000n, "0.0.5449", { minFractionDigits: 2 })).toBe("1.50 USDC");
    expect(tokenAmountText(250_000_000n, "0.0.15058")).toBe("2.5 WHBAR");
    expect(tokenAmountText(1_500_000n, ODD)).toBe(`1500000 base units of ${ODD}`);
    expect(tokenAmountText(1_500_000n, null)).toBe("1500000 base units (token id not given)");
    expect(tokenAmountText(0n, undefined)).toBe("0 base units (token id not given)");
  });
});
