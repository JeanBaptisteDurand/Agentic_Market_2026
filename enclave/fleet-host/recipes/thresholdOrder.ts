/**
 * The threshold order (spec S6 § 2 quater, P2): "Buy 1 USDC of HBAR if it drops 1 % below now,
 * until Sunday."
 *
 * Every check (5 minutes):
 * 1. two oracles (Chainlink HBAR/USD, Supra pair 432), with the same guards as Smart DCA+: nothing
 *    if either price is older than 3 h or if they differ by more than 3 % (test S9);
 * 2. the reference: the Chainlink price of the first check where both oracles are fresh and agree
 *    (the price "now", at launch); the trigger is the reference × (1 − threshold);
 * 3. crossed (the Chainlink price at or under the trigger) AND the oracles agree: one swap through
 *    the vault on the same path as the DCA (an allowed route, the venue that gives more WHBAR, a
 *    non-zero minimum output = the quote × (1 − slippage));
 * 4. then the order closes: one execution only (the host keeps that promise, src/host/fleetHost.ts).
 *
 * The order's amount is the rules' per-operation maximum of the trading token, and its end date is
 * the rules' `endsAt`: both are in the vault, which refuses anything else. No AI, so no x402
 * purchase: its only vault function is `swap`. The pool is never compared with an oracle (the test
 * pools price HBAR about 47 times above the market, test S9): V1 against V2, and the chosen venue
 * against its own quotes of the earlier checks (the host quotes the order's amount at each check).
 *
 * Pure: no I/O, no clock, no randomness. Each outcome carries a `status`, so the host writes a
 * journal line only when something changes (plus a heartbeat for the panel).
 */
import { formatUnits, formatUsdc } from "@am/sdk";
import { z } from "zod";
import type { Address } from "../src/chain/evm.ts";
import { formatPrice, gapBps, type OraclePrice } from "../src/chain/oracles.ts";
import { swapPath, type Venue } from "../src/chain/saucerswap.ts";
import { floorOutput, poolDriftBps, type PoolSample, type RouteFloors } from "./smartDcaPlus.ts";
import { percent, type Decision, type JournalData, type RecipeInfo } from "./types.ts";

export const THRESHOLD_ORDER_ID = "threshold-order";

const bps = (max: number) => z.number().int().min(0).max(max);

/** The owner's bounds. `thresholdBps` comes from the sentence ("1 %" = 100). */
export const ThresholdOrderParamsSchema = z.strictObject({
  /** Buy when the price is this far below the reference (100 = 1 %). */
  thresholdBps: z.number().int().min(10).max(5000).default(100),
  /** Oldest acceptable oracle price, seconds (test S9: 3 h). */
  maxPriceAgeSeconds: z.number().int().min(60).max(86_400).default(3 * 3600),
  /** Largest acceptable gap between Chainlink and Supra (test S9: 3 %). */
  maxOracleGapBps: bps(2000).default(300),
  /** Minimum output = quote × (1 − slippage): the order's maximum slippage. */
  slippageBps: z.number().int().min(1).max(1000).default(100),
  /** V1 and V2 quotes further apart than this: in doubt, nothing (test S9 measured 7.4 %). */
  maxVenueGapBps: bps(10_000).default(2500),
  /**
   * The chosen venue's quote further than this from its own quotes of the last 24 h (read at each
   * check while watching): in doubt, nothing, as Smart DCA+. The trigger price is public, so an
   * order is the easiest target of a pool moved just as the oracles reach it (red team goal 6, P2).
   */
  maxPoolDriftBps: bps(10_000).default(1500),
});
export type ThresholdOrderParams = z.output<typeof ThresholdOrderParamsSchema>;

export const THRESHOLD_ORDER: RecipeInfo<ThresholdOrderParams> = {
  id: THRESHOLD_ORDER_ID,
  name: "Threshold order",
  usesAi: false,
  // One swap, nothing else: no top-up (no AI), no pay, no pause.
  allowedVaultFunctions: ["swap"],
  paramsSchema: ThresholdOrderParamsSchema,
  // It looks every 5 minutes (spec S6 § 2 quater); it writes a heartbeat every `turnSeconds`.
  defaultTurnSeconds: 300,
  checkSeconds: 300,
};

/** WHBAR has 8 decimals. */
const WHBAR_DECIMALS = 8;

/** Why nothing was bought this check: the host journals a check only when this changes. */
export type OrderStatus =
  | "reference-set"
  | "watching"
  | "oracle-unreadable"
  | "stale-price"
  | "oracle-gap"
  | "no-reference"
  | "cap-used"
  | "no-quote"
  | "venue-gap"
  | "pool-drift"
  | "under-floor"
  | "ended";

export type OrderReference = {
  /** The Chainlink price the threshold is relative to (18 decimals). */
  price: bigint;
  /** When it was read (unix seconds). */
  at: number;
};

export type OrderTrading = {
  /** SaucerSwap USDC (the vault's trading token). */
  token: Address;
  tokenId: string;
  /** WHBAR (what the owner receives). */
  tokenOut: Address;
  /** The order's amount: the rules' per-operation maximum of the trading token. */
  amount: bigint;
  /** What the vault still allows in its rolling 24 h window. */
  remaining: bigint;
};

export type OrderCheckInput = {
  /** Unix seconds. */
  now: number;
  /** The rules' end date (unix seconds). */
  endsAt: number;
  chainlink: OraclePrice | null;
  supra: OraclePrice | null;
  /** Null until the first check where both oracles are fresh and agree. */
  reference: OrderReference | null;
  trading: OrderTrading;
};

/** A check that does not buy: its decision, its status, and the reference to keep (set at the first good check). */
export type OrderHold = { kind: "hold"; status: OrderStatus; decision: Decision; reference: OrderReference | null };
/** The threshold is crossed and the oracles agree: quote the order's amount, then `finishOrder`. */
export type OrderFire = { kind: "fire"; reference: OrderReference; triggerPrice: bigint; price: bigint; oracleGapBps: number; data: JournalData };
export type OrderCheck = OrderHold | OrderFire;

/** The trigger price: the reference × (1 − threshold), rounded down. */
export function triggerPriceOf(reference: bigint, thresholdBps: number): bigint {
  return (reference * BigInt(10_000 - thresholdBps)) / 10_000n;
}

const hours = (seconds: number): string => `${(seconds / 3600).toFixed(1)} h`;
const usdc = (amount: bigint): string => formatUsdc(amount, { minFractionDigits: 2 });

function hold(status: OrderStatus, verb: string, reason: string, data: JournalData, reference: OrderReference | null): OrderHold {
  return { kind: "hold", status, reference, decision: { verb, reason, data, actions: [], amount: null, tokenId: null, venue: null } };
}

/** Steps 1 and 2, and whether step 3 fires. Pure. */
export function checkOrder(input: OrderCheckInput, params: ThresholdOrderParams): OrderCheck {
  const { now, chainlink, supra, trading } = input;
  let reference = input.reference;
  const data: JournalData = { thresholdBps: String(params.thresholdBps), amountIn: usdc(trading.amount) };
  if (reference !== null) {
    data.refPrice = formatPrice(reference.price);
    data.triggerPrice = formatPrice(triggerPriceOf(reference.price, params.thresholdBps));
  }
  if (now >= input.endsAt) return hold("ended", "stop", "The order reached its end date without its threshold being crossed; nothing bought.", data, reference);
  if (chainlink === null) return hold("oracle-unreadable", "skip", "The Chainlink price could not be read; nothing done in doubt.", data, reference);
  if (supra === null) return hold("oracle-unreadable", "skip", "The Supra price could not be read; nothing done in doubt.", data, reference);
  data.chainlinkPrice = formatPrice(chainlink.price);
  data.supraPrice = formatPrice(supra.price);
  const chainlinkAge = now - chainlink.updatedAt;
  const supraAge = now - supra.updatedAt;
  data.chainlinkAgeS = String(Math.max(0, chainlinkAge));
  data.supraAgeS = String(Math.max(0, supraAge));
  if (chainlinkAge > params.maxPriceAgeSeconds) {
    return hold("stale-price", "skip", `The Chainlink price is ${hours(chainlinkAge)} old (limit ${hours(params.maxPriceAgeSeconds)}); nothing done in doubt.`, data, reference);
  }
  if (supraAge > params.maxPriceAgeSeconds) {
    return hold("stale-price", "skip", `The Supra price is ${hours(supraAge)} old (limit ${hours(params.maxPriceAgeSeconds)}); nothing done in doubt.`, data, reference);
  }
  const oracleGap = gapBps(supra.price, chainlink.price);
  data.oracleGapBps = String(oracleGap);
  if (oracleGap > params.maxOracleGapBps) {
    return hold("oracle-gap", "skip", `The two oracles differ by ${percent(oracleGap)} (limit ${percent(params.maxOracleGapBps)}); nothing done in doubt.`, data, reference);
  }

  // The reference: the first price both oracles agree on ("now", at launch).
  if (reference === null) {
    reference = { price: chainlink.price, at: now };
    const trigger = triggerPriceOf(reference.price, params.thresholdBps);
    data.refPrice = formatPrice(reference.price);
    data.triggerPrice = formatPrice(trigger);
    return hold(
      "reference-set",
      "watch",
      `Reference price ${formatPrice(reference.price)} USD (oracles agree within ${percent(oracleGap)}); buys ${usdc(trading.amount)} USDC of HBAR at ${formatPrice(trigger)} or under.`,
      data,
      reference,
    );
  }
  const trigger = triggerPriceOf(reference.price, params.thresholdBps);
  const drop = Number(((reference.price - chainlink.price) * 10_000n) / reference.price);
  data.dropBps = String(drop);
  if (chainlink.price > trigger) {
    const move = drop >= 0 ? `${percent(drop)} below` : `${percent(-drop)} above`;
    return hold("watching", "watch", `Price ${move} the reference (threshold ${percent(params.thresholdBps)}); waiting.`, data, reference);
  }
  if (trading.remaining < trading.amount) {
    return hold("cap-used", "skip", `Only ${usdc(trading.remaining)} USDC left in the vault's day cap for an order of ${usdc(trading.amount)}; waiting.`, data, reference);
  }
  return { kind: "fire", reference, triggerPrice: trigger, price: chainlink.price, oracleGapBps: oracleGap, data };
}

/** What each venue quoted for the order's amount (WHBAR base units); null when it did not answer or is not allowed. */
export type OrderQuotes = { amountIn: bigint; v2: bigint | null; v1: bigint | null };

const VENUE_LABEL = { v2: "V2", v1: "V1" } as const;

/** Step 3: the venue that gives more WHBAR, and the swap with its minimum output. Pure. */
export function finishOrder(
  fire: OrderFire,
  quotes: OrderQuotes,
  params: ThresholdOrderParams,
  trading: OrderTrading,
  pool: { history: readonly PoolSample[]; now: number } = { history: [], now: 0 },
  floors: RouteFloors = {},
): OrderHold | { kind: "buy"; decision: Decision } {
  if (quotes.amountIn !== trading.amount) throw new Error("the quotes are not for the order's amount");
  const data: JournalData = { ...fire.data };
  if (quotes.v2 !== null) data.quoteV2 = formatUnits(quotes.v2, WHBAR_DECIMALS);
  if (quotes.v1 !== null) data.quoteV1 = formatUnits(quotes.v1, WHBAR_DECIMALS);
  if (quotes.v2 === null && quotes.v1 === null) {
    return hold("no-quote", "skip", "The threshold is crossed but neither SaucerSwap V1 nor V2 quoted the order; nothing done in doubt.", data, fire.reference);
  }
  let venue: Venue;
  if (quotes.v2 !== null && quotes.v1 !== null) {
    const best = quotes.v2 >= quotes.v1 ? quotes.v2 : quotes.v1;
    const other = quotes.v2 >= quotes.v1 ? quotes.v1 : quotes.v2;
    const venueGap = gapBps(best, other);
    data.venueGapBps = String(venueGap);
    if (venueGap > params.maxVenueGapBps) {
      return hold("venue-gap", "skip", `SaucerSwap V1 and V2 quotes differ by ${percent(venueGap)} (limit ${percent(params.maxVenueGapBps)}); nothing done in doubt.`, data, fire.reference);
    }
    venue = quotes.v1 > quotes.v2 ? "v1" : "v2";
  } else {
    venue = quotes.v2 !== null ? "v2" : "v1";
  }
  data.venue = venue;
  const expectedOut = (venue === "v2" ? quotes.v2 : quotes.v1) as bigint;
  // The pool against its own quotes read at the earlier checks (never against an oracle).
  const drift = poolDriftBps(venue, (expectedOut * 10n ** 6n) / trading.amount, pool.history, pool.now);
  if (drift !== null) {
    data.poolDriftBps = String(drift);
    if (drift > params.maxPoolDriftBps) {
      return hold("pool-drift", "skip", `The threshold is crossed but the ${VENUE_LABEL[venue]} pool moved ${percent(drift)} from its own recent quotes (limit ${percent(params.maxPoolDriftBps)}); nothing done in doubt.`, data, fire.reference);
    }
  }
  // The vault's floor (red team goal 6): under it, the order holds and watches again.
  const floorOut = floorOutput(trading.amount, floors[venue] ?? 0n);
  if (floorOut > 0n) {
    if (expectedOut < floorOut) {
      // Only on this line: a buy line already carries 16 data fields (the sdk's most).
      data.floorOut = formatUnits(floorOut, WHBAR_DECIMALS);
      return hold(
        "under-floor",
        "skip",
        `The threshold is crossed but the ${VENUE_LABEL[venue]} pool gives ${formatUnits(expectedOut, WHBAR_DECIMALS)} HBAR, under the vault's price floor of ${formatUnits(floorOut, WHBAR_DECIMALS)}; nothing done (the vault would refuse it).`,
        data,
        fire.reference,
      );
    }
  }
  let minOut = (expectedOut * BigInt(10_000 - params.slippageBps)) / 10_000n;
  if (minOut < floorOut) minOut = floorOut;
  if (minOut <= 0n) return hold("no-quote", "skip", "The quote is too small for a safe minimum output; nothing done in doubt.", data, fire.reference);
  data.minOut = formatUnits(minOut, WHBAR_DECIMALS);
  const drop = Number(((fire.reference.price - fire.price) * 10_000n) / fire.reference.price);
  return {
    kind: "buy",
    decision: {
      verb: "buy",
      reason:
        `Price ${percent(drop)} below the reference (threshold ${percent(params.thresholdBps)}), oracles agree within ${percent(fire.oracleGapBps)}; ` +
        `one order on ${VENUE_LABEL[venue]}, at least ${formatUnits(minOut, WHBAR_DECIMALS)} HBAR out.`,
      data,
      actions: [
        { fn: "swap", venue, tokenIn: trading.token, tokenOut: trading.tokenOut, amountIn: trading.amount, expectedOut, minOut, path: swapPath(venue, trading.token, trading.tokenOut) },
      ],
      amount: trading.amount,
      tokenId: trading.tokenId,
      venue,
    },
  };
}

export type OrderInput = OrderCheckInput & {
  /** The venues' quotes for an amount (tests, replays). */
  quotes: (amountIn: bigint) => OrderQuotes;
  /** The vault's floor of each route (`minRate`). */
  floors?: RouteFloors;
};

/** The whole check, when the quotes are known as a function of the amount (tests, replays). */
export function decide(input: OrderInput, params: ThresholdOrderParams): OrderHold | { kind: "buy"; decision: Decision } {
  const check = checkOrder(input, params);
  if (check.kind === "hold") return check;
  return finishOrder(check, input.quotes(input.trading.amount), params, input.trading, { history: [], now: input.now }, input.floors ?? {});
}
