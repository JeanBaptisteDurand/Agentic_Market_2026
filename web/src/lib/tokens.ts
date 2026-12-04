/**
 * How the site names a token next to an amount (a budget, a cap, an approval). Anyone can create a
 * token on Hedera and choose its symbol (red team goal 2, S1): the indexer already refuses symbols
 * that name dollars or HBAR, but an anagram such as `UCSD` still reads as one. So a token whose id
 * the site does not know is always shown with its id next to its symbol, and the id is what a judge
 * checks on HashScan.
 */
import { HEDERA_TESTNET_EXTERNAL, WHBAR_TOKEN_ID } from "@am/sdk";

/** The tokens the product uses: Circle's USDC, SaucerSwap's test USDC, WHBAR. Shown by their symbol alone. */
export const KNOWN_TOKEN_IDS: ReadonlySet<string> = new Set([HEDERA_TESTNET_EXTERNAL.usdc.tokenId, HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, WHBAR_TOKEN_ID]);

/**
 * The label after an amount: the symbol of a known token; for any other, the symbol and its id
 * (`UCSD (0.0.7777777)`), or the id alone when the indexer already showed the id instead of the
 * symbol; when no id came with it, the symbol and a word that says it cannot be checked.
 */
export function tokenUnit(tokenId: string | null | undefined, symbol: string): string {
  if (tokenId === null || tokenId === undefined || tokenId === "") return `${symbol} (token id not given)`;
  if (KNOWN_TOKEN_IDS.has(tokenId)) return symbol;
  return symbol === tokenId ? tokenId : `${symbol} (${tokenId})`;
}
