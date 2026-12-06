/**
 * Smart DCA+ (spec S6 § 2, P0): "Buy HBAR every hour when it's cheaper than usual, max 2 USDC a
 * day, for a week."
 *
 * Every turn:
 * 1. two oracles (Chainlink HBAR/USD, Supra pair 432): nothing if either price is older than
 *    3 h or if they differ by more than 3 % (test S9);
 * 2. "cheap" = the Chainlink price against its own 7-day average (round history);
 * 3. a size bounded by price and volatility: a base, times (average / price) ^ k with a cap,
 *    reduced when the 24 h range is wide, nothing when it is too wide; never above the
 *    per-operation maximum nor what is left of the day's cap;
 * 4. the venue: quote SaucerSwap V2 (QuoterV2) and V1 (`getAmountsOut`), only on the exact routes
 *    the owner's rules allow (`swapRoutes`: USDC 0.0.5449 → WHBAR 0.0.15058, V2 pool at 0.3 % and
 *    the V1 pair), buy where the output is larger; a non-zero minimum output (quote × (1 −
 *    slippage)) on every swap, which the vault also requires;
 * 5. the pool is compared only with itself (V1 against V2, and against its own recent quotes),
 *    never with an oracle: the test pools price HBAR about 47 times above the market (test S9);
 * 6. the vault's price floor (each route's `minRate`, set by the owner's MCP at launch from the
 *    pool's own rate): a quote under it is no buy (the vault would refuse the swap anyway), and the
 *    minimum output is never under it.
 *
 * Nothing when in doubt, and the reason says why. The AI (when wired) only chooses the moment and
 * the size within these bounds (src/host/ai.ts clamps its answer); it never chooses the venue.
 */
import { formatUnits, formatUsdc } from "@am/sdk";
import { z } from "zod";
import type { Address } from "../src/chain/evm.ts";
import { formatPrice, gapBps, PRICE_ONE, type OraclePrice } from "../src/chain/oracles.ts";
import { rangeVolatilityBps, timeWeightedAverage, type PriceSample } from "../src/chain/priceHistory.ts";
import { swapPath, type Venue } from "../src/chain/saucerswap.ts";
import { percent, type Decision, type JournalData, type RecipeInfo } from "./types.ts";

export const SMART_DCA_PLUS_ID = "smart-dca-plus";

const bps = (max: number) => z.number().int().min(0).max(max);

/** The owner's bounds. Defaults: test S9 thresholds and spec S6 § 2. */
export const SmartDcaPlusParamsSchema = z.strictObject({
  /** Base size of a buy, as a share of the per-operation maximum (5000 = half). */
  baseBps: z.number().int().min(100).max(10_000).default(5000),
  /** Oldest acceptable oracle price, seconds (test S9: 3 h). */
  maxPriceAgeSeconds: z.number().int().min(60).max(86_400).default(3 * 3600),
  /** Largest acceptable gap between Chainlink and Supra (test S9: 3 %). */
  maxOracleGapBps: bps(2000).default(300),
  /** "Cheap" = at least this far below the 7-day average (0: any price below it). */
  minDiscountBps: bps(5000).default(0),
  /** Size multiplier = (average / price) ^ exponent, capped by `maxMultiplierBps`. */
  cheapnessExponent: z.number().int().min(0).max(8).default(4),
  maxMultiplierBps: z.number().int().min(10_000).max(40_000).default(20_000),
  /** Full size while the 24 h range stays under `calmVolatilityBps`; half at `highVolatilityBps`; nothing above. */
  calmVolatilityBps: bps(10_000).default(500),
  highVolatilityBps: bps(10_000).default(1500),
  /** Minimum output = quote × (1 − slippage). */
  slippageBps: z.number().int().min(1).max(1000).default(100),
  /** V1 and V2 quotes further apart than this: in doubt, nothing (test S9 measured 7.4 %). */
  maxVenueGapBps: bps(10_000).default(2500),
  /** The chosen venue's quote further than this from its own recent quotes: in doubt, nothing. */
  maxPoolDriftBps: bps(10_000).default(1500),
  /** Price history needed for the 7-day average, seconds (3 days) and samples. */
  minHistorySeconds: z.number().int().min(0).max(7 * 86_400).default(3 * 86_400),
  minSamples7d: z.number().int().min(1).max(500).default(12),
  /** Samples needed in the last 24 h for the volatility. */
  minSamples24h: z.number().int().min(2).max(500).default(3),
  /** Smallest buy, base units of the trading token (0.01 USDC). */
  minAmount: z.number().int().min(1).max(1_000_000_000).default(10_000),
});
export type SmartDcaPlusParams = z.output<typeof SmartDcaPlusParamsSchema>;

export const SMART_DCA_PLUS: RecipeInfo<SmartDcaPlusParams> = {
  id: SMART_DCA_PLUS_ID,
  name: "Smart DCA+",
  usesAi: true,
  // `topUp` pays for its own AI decisions (x402) from the owner's Circle USDC, under its sub-cap.
  allowedVaultFunctions: ["swap", "topUp"],
  paramsSchema: SmartDcaPlusParamsSchema,
  defaultTurnSeconds: 3600,
};

const DAY = 86_400;
const WEEK = 7 * DAY;
/** The trading token (SaucerSwap USDC) has 6 decimals; WHBAR has 8. */
const TOKEN_IN_UNIT = 10n ** 6n;
const WHBAR_DECIMALS = 8;
/** Sizes are rounded down to 0.01 USDC. */
const SIZE_STEP = 10_000n;

export type TradingToken = {
  /** SaucerSwap USDC address (the vault's trading token). */
  token: Address;
  tokenId: string;
  /** WHBAR (what the owner receives). */
  tokenOut: Address;
  /** The vault's per-operation maximum for this token. */
  maxPerOp: bigint;
  /** What the vault still allows in its rolling 24 h window. */
  remaining: bigint;
};

export type DcaPlanInput = {
  /** Unix seconds. */
  now: number;
  /** The rules' end date (unix seconds). */
  endsAt: number;
  chainlink: OraclePrice | null;
  supra: OraclePrice | null;
  /** Chainlink samples of the last 7 days (18 decimals), any order. */
  history: readonly PriceSample[];
  trading: TradingToken;
};

/** What a venue quoted for `amountIn` (WHBAR base units); null when it did not answer. */
export type VenueQuotes = { amountIn: bigint; v2: bigint | null; v1: bigint | null };

/** A past quote of one venue: WHBAR base units for one whole trading token. */
export type PoolSample = { at: number; venue: Venue; perUnit: bigint };

/**
 * The vault's price floor of each allowed route (`minRate`: least output per unit of input × 1e18,
 * in base units), from the owner's rules; a venue absent or at 0 has no floor beyond "non-zero".
 */
export type RouteFloors = Partial<Record<Venue, bigint>>;

/** The least output the vault accepts for `amountIn` on a route (`AgentVault._checkSwap`: amountIn × minRate / 1e18, rounded down). */
export function floorOutput(amountIn: bigint, minRate: bigint): bigint {
  return (amountIn * minRate) / 10n ** 18n;
}

export type DcaBuyPlan = {
  kind: "buy";
  /** The bounded size: the AI may lower it, never raise it. */
  amount: bigint;
  facts: {
    chainlink: bigint;
    supra: bigint;
    oracleGapBps: number;
    average7d: bigint;
    /** Positive: below the average. */
    discountBps: number;
    volatilityBps: number;
    multiplierBps: number;
    volFactorBps: number;
  };
  data: JournalData;
};

export type DcaPlan = { kind: "skip"; decision: Decision } | DcaBuyPlan;

function skip(reason: string, data: JournalData, verb = "skip"): { kind: "skip"; decision: Decision } {
  return { kind: "skip", decision: { verb, reason, data, actions: [], amount: null, tokenId: null, venue: null } };
}

const hours = (seconds: number): string => `${(seconds / 3600).toFixed(1)} h`;

/** Steps 1 to 3: the oracles, "cheap", and the bounded size. Pure. */
export function planBuy(input: DcaPlanInput, params: SmartDcaPlusParams): DcaPlan {
  const { now, chainlink, supra, trading } = input;
  const data: JournalData = {};
  if (now >= input.endsAt) return skip("The rules have ended: nothing more to buy.", data, "stop");
  if (chainlink === null) return skip("The Chainlink price could not be read; nothing done in doubt.", data);
  if (supra === null) return skip("The Supra price could not be read; nothing done in doubt.", data);
  data.chainlinkPrice = formatPrice(chainlink.price);
  data.supraPrice = formatPrice(supra.price);

  // 1. Two oracles, fresh and in agreement.
  const chainlinkAge = now - chainlink.updatedAt;
  const supraAge = now - supra.updatedAt;
  data.chainlinkAgeS = String(Math.max(0, chainlinkAge));
  data.supraAgeS = String(Math.max(0, supraAge));
  if (chainlinkAge > params.maxPriceAgeSeconds) {
    return skip(`The Chainlink price is ${hours(chainlinkAge)} old (limit ${hours(params.maxPriceAgeSeconds)}); nothing done in doubt.`, data);
  }
  if (supraAge > params.maxPriceAgeSeconds) {
    return skip(`The Supra price is ${hours(supraAge)} old (limit ${hours(params.maxPriceAgeSeconds)}); nothing done in doubt.`, data);
  }
  const oracleGap = gapBps(supra.price, chainlink.price);
  data.oracleGapBps = String(oracleGap);
  if (oracleGap > params.maxOracleGapBps) {
    return skip(`The two oracles differ by ${percent(oracleGap)} (limit ${percent(params.maxOracleGapBps)}); nothing done in doubt.`, data);
  }

  // 2. Cheap: the Chainlink price against its own 7-day average.
  const samples = [...input.history.filter((s) => s.at >= now - WEEK && s.at <= now), { price: chainlink.price, at: chainlink.updatedAt }];
  const twap = timeWeightedAverage(samples, now - WEEK, now);
  // Each condition says its own reason (launch check of 6/12, LAUNCH-1: "Only 150.6 h of price history (need
  // 72.0 h)" was the sample count failing, printed as the hours).
  if (twap === null || twap.coveredSeconds < params.minHistorySeconds) {
    const covered = twap?.coveredSeconds ?? 0;
    return skip(`Only ${hours(covered)} of price history (need ${hours(params.minHistorySeconds)}); nothing done in doubt.`, data);
  }
  if (samples.length < params.minSamples7d) {
    return skip(`Only ${samples.length} price samples in 7 days (need ${params.minSamples7d}); nothing done in doubt.`, data);
  }
  const average = twap.average;
  data.avg7d = formatPrice(average);
  const discount = Number(((average - chainlink.price) * 10_000n) / average);
  data.discountBps = String(discount);
  if (chainlink.price >= average) {
    return skip(`Price ${percent(-discount)} above its 7-day average; waiting for a cheaper hour.`, data, "wait");
  }
  if (discount < params.minDiscountBps) {
    return skip(`Price only ${percent(discount)} below its 7-day average (need ${percent(params.minDiscountBps)}); waiting.`, data, "wait");
  }

  // 3. The size: a base, times (average / price) ^ k (capped), reduced by the 24 h volatility.
  const recent = samples.filter((s) => s.at >= now - DAY);
  const volatility = recent.length >= params.minSamples24h ? rangeVolatilityBps(recent) : null;
  if (volatility === null) {
    return skip(`Only ${recent.length} prices in the last 24 h (need ${params.minSamples24h}); nothing done in doubt.`, data);
  }
  data.vol24hBps = String(volatility);
  if (volatility > params.highVolatilityBps) {
    return skip(`The 24 h price range is ${percent(volatility)} (limit ${percent(params.highVolatilityBps)}); nothing done in doubt.`, data);
  }
  const ratio = (average * PRICE_ONE) / chainlink.price;
  let multiplier = PRICE_ONE;
  for (let i = 0; i < params.cheapnessExponent; i++) multiplier = (multiplier * ratio) / PRICE_ONE;
  const cap = (BigInt(params.maxMultiplierBps) * PRICE_ONE) / 10_000n;
  if (multiplier > cap) multiplier = cap;
  const multiplierBps = Number((multiplier * 10_000n) / PRICE_ONE);
  let volFactorBps = 10_000;
  if (volatility > params.calmVolatilityBps) {
    const span = Math.max(1, params.highVolatilityBps - params.calmVolatilityBps);
    volFactorBps = 10_000 - Math.floor((5000 * (volatility - params.calmVolatilityBps)) / span);
  }
  data.sizeBps = String(Math.floor((multiplierBps * volFactorBps) / 10_000));

  const base = (trading.maxPerOp * BigInt(params.baseBps)) / 10_000n;
  let amount = (((base * multiplier) / PRICE_ONE) * BigInt(volFactorBps)) / 10_000n;
  if (amount > trading.maxPerOp) amount = trading.maxPerOp;
  if (amount > trading.remaining) amount = trading.remaining;
  amount = (amount / SIZE_STEP) * SIZE_STEP;
  const minAmount = BigInt(params.minAmount);
  if (trading.remaining < minAmount) {
    return skip(`Today's cap is used up (${formatUsdc(trading.remaining, { minFractionDigits: 2 })} USDC left); waiting.`, data, "wait");
  }
  if (amount < minAmount) {
    return skip(`The bounded size ${formatUsdc(amount, { minFractionDigits: 2 })} USDC is under the minimum of ${formatUsdc(minAmount, { minFractionDigits: 2 })}.`, data);
  }
  data.amountIn = formatUsdc(amount, { minFractionDigits: 2 });
  return {
    kind: "buy",
    amount,
    facts: {
      chainlink: chainlink.price,
      supra: supra.price,
      oracleGapBps: oracleGap,
      average7d: average,
      discountBps: discount,
      volatilityBps: volatility,
      multiplierBps,
      volFactorBps,
    },
    data,
  };
}

const VENUE_LABEL = { v2: "V2", v1: "V1" } as const;

/**
 * Steps 4 and 5: the venue that gives more WHBAR for `plan.amount`, the pool compared only with
 * itself, and the minimum output. `quotes.amountIn` must be the plan's amount. Pure.
 */
export function finishBuy(
  plan: DcaBuyPlan,
  quotes: VenueQuotes,
  params: SmartDcaPlusParams,
  trading: Pick<TradingToken, "token" | "tokenId" | "tokenOut">,
  poolHistory: readonly PoolSample[],
  now: number,
  floors: RouteFloors = {},
): Decision {
  if (quotes.amountIn !== plan.amount) throw new Error("the quotes are not for the planned amount");
  const data: JournalData = { ...plan.data };
  if (quotes.v2 !== null) data.quoteV2 = formatUnits(quotes.v2, WHBAR_DECIMALS);
  if (quotes.v1 !== null) data.quoteV1 = formatUnits(quotes.v1, WHBAR_DECIMALS);
  const noBuy = (reason: string): Decision => ({ verb: "skip", reason, data, actions: [], amount: null, tokenId: null, venue: null });

  if (quotes.v2 === null && quotes.v1 === null) return noBuy("Neither SaucerSwap V1 nor V2 quoted this size; nothing done in doubt.");
  let venue: Venue;
  let advantage: string;
  if (quotes.v2 !== null && quotes.v1 !== null) {
    const best = quotes.v2 >= quotes.v1 ? quotes.v2 : quotes.v1;
    const other = quotes.v2 >= quotes.v1 ? quotes.v1 : quotes.v2;
    const venueGap = gapBps(best, other);
    data.venueGapBps = String(venueGap);
    if (venueGap > params.maxVenueGapBps) {
      return noBuy(`SaucerSwap V1 and V2 quotes differ by ${percent(venueGap)} (limit ${percent(params.maxVenueGapBps)}); nothing done in doubt.`);
    }
    venue = quotes.v1 > quotes.v2 ? "v1" : "v2";
    advantage = `${VENUE_LABEL[venue]} gives ${percent(venueGap)} more HBAR than ${VENUE_LABEL[venue === "v2" ? "v1" : "v2"]}`;
  } else {
    venue = quotes.v2 !== null ? "v2" : "v1";
    advantage = `only ${VENUE_LABEL[venue]} quoted`;
  }
  data.venue = venue;
  const expectedOut = (venue === "v2" ? quotes.v2 : quotes.v1) as bigint;

  // The pool against its own recent quotes (never against an oracle).
  const drift = poolDriftBps(venue, (expectedOut * TOKEN_IN_UNIT) / plan.amount, poolHistory, now);
  if (drift !== null) {
    data.poolDriftBps = String(drift);
    if (drift > params.maxPoolDriftBps) {
      return noBuy(`The ${VENUE_LABEL[venue]} pool moved ${percent(drift)} from its own recent quotes (limit ${percent(params.maxPoolDriftBps)}); nothing done in doubt.`);
    }
  }

  // The vault's floor (red team goal 6): a pool that pays under it is no buy, whatever moved it.
  const floorOut = floorOutput(plan.amount, floors[venue] ?? 0n);
  if (floorOut > 0n) {
    if (expectedOut < floorOut) {
      // Only on this line: a buy line already carries 16 data fields (the sdk's most).
      data.floorOut = formatUnits(floorOut, WHBAR_DECIMALS);
      return noBuy(
        `The ${VENUE_LABEL[venue]} pool gives ${formatUnits(expectedOut, WHBAR_DECIMALS)} HBAR for ${formatUsdc(plan.amount, { minFractionDigits: 2 })} USDC, under the vault's price floor of ${formatUnits(floorOut, WHBAR_DECIMALS)}; nothing done (the vault would refuse it).`,
      );
    }
  }
  let minOut = (expectedOut * BigInt(10_000 - params.slippageBps)) / 10_000n;
  if (minOut < floorOut) minOut = floorOut;
  if (minOut <= 0n) return noBuy("The quote is too small for a safe minimum output; nothing done in doubt.");
  data.minOut = formatUnits(minOut, WHBAR_DECIMALS);
  const reason =
    `Price ${percent(plan.facts.discountBps)} below its 7-day average, oracles agree within ${percent(plan.facts.oracleGapBps)}; ` +
    `${advantage}.`;
  return {
    verb: "buy",
    reason,
    data,
    actions: [
      {
        fn: "swap",
        venue,
        tokenIn: trading.token,
        tokenOut: trading.tokenOut,
        amountIn: plan.amount,
        expectedOut,
        minOut,
        path: swapPath(venue, trading.token, trading.tokenOut),
      },
    ],
    amount: plan.amount,
    tokenId: trading.tokenId,
    venue,
  };
}

export type DcaInput = DcaPlanInput & {
  /** The venues' quotes for an amount (a pure function: the host reads them after planning). */
  quotes: (amountIn: bigint) => VenueQuotes;
  poolHistory?: readonly PoolSample[];
  floors?: RouteFloors;
};

/** The whole decision, when the quotes are known as a function of the amount (tests, replays). */
export function decide(input: DcaInput, params: SmartDcaPlusParams): Decision {
  const plan = planBuy(input, params);
  if (plan.kind === "skip") return plan.decision;
  return finishBuy(plan, input.quotes(plan.amount), params, input.trading, input.poolHistory ?? [], input.now, input.floors ?? {});
}

/**
 * How far a venue's quote (`perUnit`, WHBAR base units per whole trading token) is from that
 * venue's own quotes of the last 24 h, in basis points; null with fewer than 3 of them. Only
 * quotes read BEFORE this turn count (`at < now`): the host records this turn's quotes before it
 * decides, and a moved pool must not be part of the reference it is judged against (red team
 * goal 6, P1: with it in the mean, an 18 % move read as 14 %, under the 15 % bound).
 */
export function poolDriftBps(venue: Venue, perUnit: bigint, poolHistory: readonly PoolSample[], now: number): number | null {
  const own = poolHistory.filter((s) => s.venue === venue && s.at >= now - DAY && s.at < now);
  if (own.length < 3) return null;
  const mean = own.reduce((sum, s) => sum + s.perUnit, 0n) / BigInt(own.length);
  return mean > 0n ? gapBps(perUnit, mean) : null;
}

/** The pool sample to remember after reading a quote. */
export function poolSample(venue: Venue, amountIn: bigint, amountOut: bigint, at: number): PoolSample {
  return { at, venue, perUnit: (amountOut * TOKEN_IN_UNIT) / amountIn };
}
