/**
 * The two HBAR/USD oracles of Smart DCA+ and the Sentinel (spec S6 § 2, test S9), read with
 * `eth_call`, for free:
 * - Chainlink `latestRoundData` / `getRoundData` (8 decimals);
 * - Supra push, pair 432, `getSvalue` (18 decimals, time in milliseconds).
 *
 * Every price is normalised to 18 decimals (`PRICE_ONE` = 1 USD), so the two can be compared.
 */
import { CHAINLINK_AGGREGATOR_ABI, SUPRA_PUSH_ABI } from "../abi.ts";
import { readContract, type Address, type EthCall } from "./evm.ts";

/** 1 USD with 18 decimals: every price in this package uses this scale. */
export const PRICE_ONE = 10n ** 18n;

/** Supra's HBAR/USD pair on Hedera testnet (test S9: its price matches Chainlink's). */
export const SUPRA_HBAR_USD_PAIR = 432n;

/** Chainlink HBAR/USD has 8 decimals on Hedera testnet (test S9). */
export const CHAINLINK_DECIMALS = 8;

/** A price (18 decimals) and when the oracle last updated it (unix seconds). */
export type OraclePrice = { price: bigint; updatedAt: number };

export type ChainlinkRound = OraclePrice & { roundId: bigint };

export class OracleError extends Error {
  override name = "OracleError";
}

/** Rescales an integer price from `decimals` to 18 decimals. */
export function toPrice18(value: bigint, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new OracleError(`bad decimals: ${decimals}`);
  return decimals <= 18 ? value * 10n ** BigInt(18 - decimals) : value / 10n ** BigInt(decimals - 18);
}

function toRound(raw: readonly [bigint, bigint, bigint, bigint, bigint], decimals: number): ChainlinkRound | null {
  const [roundId, answer, , updatedAt] = raw;
  if (answer <= 0n || updatedAt === 0n) return null;
  return { roundId, price: toPrice18(answer, decimals), updatedAt: Number(updatedAt) };
}

export async function readChainlinkLatest(ethCall: EthCall, aggregator: Address, decimals = CHAINLINK_DECIMALS): Promise<ChainlinkRound> {
  const raw = await readContract(ethCall, { address: aggregator, abi: CHAINLINK_AGGREGATOR_ABI, functionName: "latestRoundData" });
  const round = toRound(raw, decimals);
  if (round === null) throw new OracleError("Chainlink returned no price");
  return round;
}

/** One past round; null when it does not exist (before the phase began) or the call reverts. */
export async function readChainlinkRound(
  ethCall: EthCall,
  aggregator: Address,
  roundId: bigint,
  decimals = CHAINLINK_DECIMALS,
): Promise<ChainlinkRound | null> {
  try {
    const raw = await readContract(ethCall, { address: aggregator, abi: CHAINLINK_AGGREGATOR_ABI, functionName: "getRoundData", args: [roundId] });
    return toRound(raw, decimals);
  } catch {
    return null;
  }
}

export async function readSupra(ethCall: EthCall, feed: Address, pair = SUPRA_HBAR_USD_PAIR): Promise<OraclePrice> {
  const [, decimals, timeMs, price] = await readContract(ethCall, { address: feed, abi: SUPRA_PUSH_ABI, functionName: "getSvalue", args: [pair] });
  if (price === 0n || timeMs === 0n) throw new OracleError(`Supra pair ${pair} returned no price`);
  return { price: toPrice18(price, Number(decimals)), updatedAt: Number(timeMs / 1000n) };
}

/** |a − b| / b in basis points (b is the reference: Chainlink). */
export function gapBps(a: bigint, reference: bigint): number {
  if (reference <= 0n) throw new OracleError("reference price must be positive");
  const diff = a > reference ? a - reference : reference - a;
  return Number((diff * 10_000n) / reference);
}

/** A price with 18 decimals as a short decimal string (`0.05036552`), for journals. */
export function formatPrice(price: bigint, digits = 8): string {
  const scale = 10n ** BigInt(18 - digits);
  const rounded = (price + scale / 2n) / scale;
  const whole = rounded / 10n ** BigInt(digits);
  const fraction = (rounded % 10n ** BigInt(digits)).toString().padStart(digits, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}
