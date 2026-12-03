/**
 * SaucerSwap quotes and swap paths on Hedera testnet (spec S6 § 2, test S9):
 * - V2: QuoterV2 `quoteExactInput(path, amountIn)`; the path is packed as
 *   `tokenIn ‖ fee (3 bytes) ‖ tokenOut` (0.3 % = `0x000bb8`), as the vault's `swap` expects;
 * - V1: RouterV3 `getAmountsOut(amountIn, [tokenIn, tokenOut])`; the vault's V1 path is the
 *   packed token addresses (20 bytes each).
 *
 * The test pools price HBAR about 47 times above the market (test S9): a quote is only ever
 * compared with another quote, never with an oracle.
 */
import { concat, numberToHex, type Hex } from "viem";
import { toLongZeroAddress, WHBAR_TOKEN_ID } from "@am/sdk";
import { SAUCERSWAP_QUOTER_V2_ABI, SAUCERSWAP_ROUTER_V1_ABI } from "../abi.ts";
import { lower, readContract, type Address, type EthCall } from "./evm.ts";

/** The fee tier of pool n° 91 (SaucerSwap USDC / WHBAR): 0.3 %. */
export const V2_FEE_0_3_PERCENT = 3000;

/** WHBAR `0.0.15058` as a token address in paths (`0x…3ad2`). */
export const WHBAR_ADDRESS: Address = toLongZeroAddress(WHBAR_TOKEN_ID);

export type Venue = "v2" | "v1";

/** The journal names of the venues (`VENUES` in the sdk). */
export const VENUE_JOURNAL_NAME = { v2: "saucerswap-v2", v1: "saucerswap-v1" } as const;

export function encodeV2Path(tokenIn: Address, tokenOut: Address, fee = V2_FEE_0_3_PERCENT): Hex {
  if (!Number.isInteger(fee) || fee < 0 || fee >= 2 ** 24) throw new Error(`bad fee tier: ${fee}`);
  return concat([lower(tokenIn), numberToHex(fee, { size: 3 }), lower(tokenOut)]);
}

export function encodeV1Path(tokens: readonly Address[]): Hex {
  if (tokens.length < 2) throw new Error("a V1 path has at least two tokens");
  return concat(tokens.map(lower));
}

/** The swap path the vault takes for this venue. */
export function swapPath(venue: Venue, tokenIn: Address, tokenOut: Address): Hex {
  return venue === "v2" ? encodeV2Path(tokenIn, tokenOut) : encodeV1Path([tokenIn, tokenOut]);
}

/** WHBAR out for `amountIn` on V2; null when the quoter reverts or answers 0. */
export async function quoteV2(ethCall: EthCall, quoter: Address, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint | null> {
  try {
    const [amountOut] = await readContract(ethCall, {
      address: quoter,
      abi: SAUCERSWAP_QUOTER_V2_ABI,
      functionName: "quoteExactInput",
      args: [encodeV2Path(tokenIn, tokenOut), amountIn],
    });
    return amountOut > 0n ? amountOut : null;
  } catch {
    return null;
  }
}

/** WHBAR out for `amountIn` on V1; null when the router reverts or answers 0. */
export async function quoteV1(ethCall: EthCall, router: Address, tokenIn: Address, tokenOut: Address, amountIn: bigint): Promise<bigint | null> {
  try {
    const amounts = await readContract(ethCall, {
      address: router,
      abi: SAUCERSWAP_ROUTER_V1_ABI,
      functionName: "getAmountsOut",
      args: [amountIn, [lower(tokenIn), lower(tokenOut)]],
    });
    const out = amounts[amounts.length - 1];
    return out !== undefined && out > 0n ? out : null;
  } catch {
    return null;
  }
}
