/**
 * Formatting for the display APIs: exact decimal amounts (`"0.50"`), short amounts for our
 * one-line texts (`"9.97"`), ISO times, and texts cut to a schema's length.
 */
import { HEDERA_TESTNET_EXTERNAL, WHBAR_TOKEN_ID, formatUnits, fromLongZeroAddress } from "@am/sdk";

/** Exact amount in token units, with at least 2 fraction digits (`2000000n`, 6 → `"2.00"`). */
export function fmtAmount(value: bigint, decimals: number): string {
  return formatUnits(value, decimals, { minFractionDigits: Math.min(2, decimals) });
}

/** A signed exact amount (`-15000n`, 6 → `"-0.015"`). */
export function fmtSignedAmount(value: bigint, decimals: number): string {
  return value < 0n ? `-${fmtAmount(-value, decimals)}` : fmtAmount(value, decimals);
}

/**
 * A short amount for a sentence ("Bought 9.97 HBAR for 0.50 USDC"): 2 decimals from 1 up
 * (no decimals from 100 up when whole), up to 4 below 1, the exact value when tinier.
 */
export function textAmount(value: bigint, decimals: number): string {
  const exact = formatUnits(value, decimals);
  const [whole = "0", fraction = ""] = exact.split(".");
  if (fraction === "") return BigInt(whole) >= 100n ? whole : `${whole}.00`;
  if (whole !== "0") return `${whole}.${fraction.slice(0, 2).padEnd(2, "0")}`;
  const four = fraction.slice(0, 4).replace(/0+$/, "");
  if (four === "") return `0.${fraction}`;
  return `0.${four.padEnd(2, "0")}`;
}

/** Cuts a text to at most `max` UTF-16 units (what zod's `max` counts), on a code point boundary, ending with `…`. */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const point of Array.from(text)) {
    if (out.length + point.length > max - 1) break;
    out += point;
  }
  return `${out}…`;
}

export function unixToIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

// ---------------------------------------------------------------- tokens

export type TokenInfo = {
  tokenId: string;
  /** The API symbol (`USDC`, `WHBAR`). */
  symbol: string;
  /** The word in a sentence (`HBAR` for WHBAR). */
  word: string;
  decimals: number;
  /** A longer label for the site (`USDC (SaucerSwap test)`). */
  label: string;
};

const KNOWN_TOKENS: TokenInfo[] = [
  { tokenId: HEDERA_TESTNET_EXTERNAL.usdc.tokenId, symbol: "USDC", word: "USDC", decimals: 6, label: "USDC" },
  { tokenId: HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, symbol: "USDC", word: "USDC", decimals: 6, label: "USDC (SaucerSwap test)" },
  { tokenId: WHBAR_TOKEN_ID, symbol: "WHBAR", word: "HBAR", decimals: 8, label: "WHBAR" },
];

/** What we know of a token without asking: the two test USDCs and WHBAR. */
export function knownToken(tokenId: string): TokenInfo | null {
  return KNOWN_TOKENS.find((t) => t.tokenId === tokenId) ?? null;
}

/** The `0.0.x` id of an HTS token from its long-zero EVM address; null otherwise. */
export function tokenIdOfAddress(address: string): string | null {
  try {
    return fromLongZeroAddress(address);
  } catch {
    return null;
  }
}

export const HBAR_DECIMALS = 8;
export const USDC_DECIMALS = 6;

/**
 * Names only the tokens we know may carry (`knownToken`): any other token named so is an
 * impersonation. `USD` covers USDC, USDT and a bare `USD`, which reads as dollars next to an amount.
 */
const RESERVED_SYMBOL_WORDS = ["USD", "HBAR"];

/** Digits read as the letters they look like (`U5DC`, `H8AR`, `U$D` is already refused as not plain). */
const SYMBOL_LEET: Readonly<Record<string, string>> = { "0": "O", "1": "I", "2": "Z", "3": "E", "4": "A", "5": "S", "6": "G", "7": "T", "8": "B", "9": "G" };

/**
 * The symbol to show for a token we do not know (its mirror node `symbol`, which whoever created
 * the token chose freely): kept only when it is 1 to 12 plain ASCII letters and digits (with `.`,
 * `_` or `-` inside) and names neither dollars nor HBAR, in any case, with any separator, or with
 * digits read as letters (`USD`, `usdc`, `U.S.D`, `U5DC`, `H8AR`); otherwise the token id.
 * So a token an owner names in their own vault can neither pass for USDC on the site, the panel or
 * a journal line, nor carry a bidi override, an invisible character or markup into them. This is
 * a list of the names we hold, not a check of every possible look-alike: the token id is always
 * in the API answer next to the symbol.
 */
export function displaySymbol(symbol: string | null, tokenId: string): string {
  if (symbol === null || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,10}[A-Za-z0-9])?$/.test(symbol)) return tokenId;
  const plain = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const read = plain.replace(/[0-9]/g, (d) => SYMBOL_LEET[d] ?? d);
  return RESERVED_SYMBOL_WORDS.some((w) => plain.includes(w) || read.includes(w)) ? tokenId : symbol;
}
