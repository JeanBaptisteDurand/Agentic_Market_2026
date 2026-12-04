/**
 * How every surface names a token next to an amount (a budget, a cap, an approval, a journal line).
 * Anyone can create a token on Hedera and choose its symbol (red team goal 2, S1): the indexer
 * already refuses symbols that name dollars or HBAR, but an anagram such as `UCSD` still reads as
 * one, and a symbol could be missing. So only the tokens the product uses are shown by their symbol
 * alone; any other token is shown with its id, which is what a judge checks on HashScan.
 *
 * One rule for the site (`web/src/lib/tokens.ts` re-exports it), the CLI's MCP fleet tools, and the
 * panel's pane (a mod cannot import workspace packages: `packages/claude-plugin/hooks/model.ts`
 * holds a copy that `packages/claude-plugin/unit/tokens.spec.ts` checks against this file).
 */
import { formatUnits } from "./amounts.ts";
import { HEDERA_TESTNET_EXTERNAL, WHBAR_TOKEN_ID } from "./constants.ts";

/** A token the product uses: its symbol (shown alone), a longer label, its decimals. */
export type KnownToken = {
  readonly tokenId: string;
  /** `USDC`, `WHBAR`: what is shown after an amount. */
  readonly symbol: string;
  /** Which one, when two share a symbol (`USDC (SaucerSwap)`). */
  readonly label: string;
  readonly decimals: number;
};

/** The tokens the product uses: Circle's USDC, SaucerSwap's test USDC, WHBAR. */
export const KNOWN_TOKENS: readonly KnownToken[] = [
  { tokenId: HEDERA_TESTNET_EXTERNAL.usdc.tokenId, symbol: "USDC", label: "USDC", decimals: HEDERA_TESTNET_EXTERNAL.usdc.decimals },
  { tokenId: HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, symbol: "USDC", label: "USDC (SaucerSwap)", decimals: HEDERA_TESTNET_EXTERNAL.saucerUsdc.decimals },
  { tokenId: WHBAR_TOKEN_ID, symbol: "WHBAR", label: "WHBAR", decimals: 8 },
];

const BY_ID: ReadonlyMap<string, KnownToken> = new Map(KNOWN_TOKENS.map((t) => [t.tokenId, t]));

/** The ids of `KNOWN_TOKENS`. */
export const KNOWN_TOKEN_IDS: ReadonlySet<string> = new Set(BY_ID.keys());

/** The two test USDCs (what the panel's "USDC today" adds up). */
export const USDC_TOKEN_IDS: ReadonlySet<string> = new Set([HEDERA_TESTNET_EXTERNAL.usdc.tokenId, HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId]);

/** The product's entry for `tokenId`; null for any other token (or no id). */
export function knownToken(tokenId: string | null | undefined): KnownToken | null {
  return typeof tokenId === "string" ? (BY_ID.get(tokenId) ?? null) : null;
}

/** Said when an amount came without its token id: nothing can be checked. */
export const TOKEN_ID_NOT_GIVEN = "token id not given";

/**
 * The label after an amount: the product's symbol of a known token (whatever symbol came with it);
 * for any other, the symbol and its id (`UCSD (0.0.7777777)`), or the id alone when there is no
 * symbol or the symbol already is the id; when no id came with it, the symbol (or `token`) and a
 * word that says it cannot be checked.
 */
export function tokenUnit(tokenId: string | null | undefined, symbol: string | null | undefined): string {
  const said = typeof symbol === "string" ? symbol.trim() : "";
  if (tokenId === null || tokenId === undefined || tokenId === "") return `${said === "" ? "token" : said} (${TOKEN_ID_NOT_GIVEN})`;
  const known = BY_ID.get(tokenId);
  if (known !== undefined) return known.symbol;
  return said === "" || said === tokenId ? tokenId : `${said} (${tokenId})`;
}

/**
 * Amounts in a row that is cut at its end (a 60-character journal row, the panel's one-line rows):
 * `0.50 / 2.00 USDC` for a known token; for any other, its id in brackets FIRST
 * (`[0.0.7777777] 0.50 / 2.00`), so a cut takes the amounts before the id. Put at the end, the id of
 * an unknown token could be cut into a known one (`0.0.54491` cut after 8 characters reads
 * `0.0.5449`, SaucerSwap's USDC), or dropped and leave the amounts unnamed.
 * Without an id: `[token id not given] 0.50`.
 */
export function tokenAmountsInRow(amounts: string, tokenId: string | null | undefined): string {
  if (tokenId === null || tokenId === undefined || tokenId === "") return `[${TOKEN_ID_NOT_GIVEN}] ${amounts}`;
  const known = BY_ID.get(tokenId);
  return known !== undefined ? `${amounts} ${known.symbol}` : `[${tokenId}] ${amounts}`;
}

/**
 * `tokenAmountText` for a row cut at its end: `1.5 USDC` for a known token, `[0.0.7777777] 1500000
 * base units` for any other (the id before the amount, see `tokenAmountsInRow`).
 */
export function tokenAmountTextInRow(baseUnits: bigint, tokenId: string | null | undefined, options?: { minFractionDigits?: number }): string {
  const known = knownToken(tokenId);
  return known !== null ? `${formatUnits(baseUnits, known.decimals, options)} ${known.symbol}` : tokenAmountsInRow(`${baseUnits} base units`, tokenId);
}

/**
 * An amount of base units in words: `1.5 USDC` for a known token (its decimals); for any other,
 * `1500000 base units of 0.0.7777777` (its decimals are the token creator's choice, so nothing is
 * scaled); without an id, `1500000 base units (token id not given)`.
 */
export function tokenAmountText(baseUnits: bigint, tokenId: string | null | undefined, options?: { minFractionDigits?: number }): string {
  const known = knownToken(tokenId);
  if (known !== null) return `${formatUnits(baseUnits, known.decimals, options)} ${known.symbol}`;
  if (tokenId === null || tokenId === undefined || tokenId === "") return `${baseUnits} base units (${TOKEN_ID_NOT_GIVEN})`;
  return `${baseUnits} base units of ${tokenId}`;
}
