import { DecisionMessageSchema, detectUnsafeText, parseUnits, toLongZeroAddress } from "@am/sdk";
import { describe, expect, it } from "vitest";
import {
  checkOrder,
  decide,
  THRESHOLD_ORDER,
  ThresholdOrderParamsSchema,
  triggerPriceOf,
  type OrderInput,
  type OrderReference,
} from "../recipes/thresholdOrder.ts";
import { getRecipe } from "../recipes/index.ts";
import type { Decision, SwapAction } from "../recipes/types.ts";
import { encodeV1Path, encodeV2Path, WHBAR_ADDRESS } from "../src/chain/saucerswap.ts";

const params = ThresholdOrderParamsSchema.parse({ thresholdBps: 100 });
const NOW = 1_796_319_600;
const HOUR = 3600;
const USDC = toLongZeroAddress("0.0.5449");
const price = (usd: string) => parseUnits(usd, 18);
const usdc = (amount: string) => parseUnits(amount, 6);
const whbar = (amount: string) => parseUnits(amount, 8);
const pool = (hbarPerUsdc: string) => (amountIn: bigint) => (amountIn * whbar(hbarPerUsdc)) / 10n ** 6n;
const REFERENCE: OrderReference = { price: price("0.0505"), at: NOW - HOUR };

function input(overrides: Partial<OrderInput> = {}): OrderInput {
  return {
    now: NOW,
    endsAt: NOW + 2 * 86_400,
    chainlink: { price: price("0.0499"), updatedAt: NOW - 90 },
    supra: { price: price("0.04995"), updatedAt: NOW - 600 },
    reference: REFERENCE,
    trading: { token: USDC, tokenId: "0.0.5449", tokenOut: WHBAR_ADDRESS, amount: usdc("1"), remaining: usdc("1") },
    quotes: (amountIn) => ({ amountIn, v2: pool("0.42380807")(amountIn), v1: pool("0.39469369")(amountIn) }),
    ...overrides,
  };
}

const bought = (r: ReturnType<typeof decide>): Decision => {
  if (r.kind !== "buy") throw new Error(`expected a buy, got ${r.status}: ${r.decision.reason}`);
  return r.decision;
};
const swapOf = (d: Decision): SwapAction => {
  expect(d.actions).toHaveLength(1);
  const action = d.actions[0]!;
  if (action.fn !== "swap") throw new Error(`expected a swap, got ${action.fn}`);
  return action;
};

describe("threshold order recipe", () => {
  it("may call only swap, buys no AI, and looks every 5 minutes", () => {
    expect(THRESHOLD_ORDER.allowedVaultFunctions).toEqual(["swap"]);
    expect(THRESHOLD_ORDER.usesAi).toBe(false);
    expect(THRESHOLD_ORDER.checkSeconds).toBe(300);
    expect(getRecipe("threshold-order")).toBe(THRESHOLD_ORDER);
    expect(params).toMatchObject({ maxPriceAgeSeconds: 3 * HOUR, maxOracleGapBps: 300, slippageBps: 100 });
    expect(ThresholdOrderParamsSchema.safeParse({ thresholdBps: 0 }).success).toBe(false);
    expect(ThresholdOrderParamsSchema.safeParse({ thresholdBps: 100, extra: 1 }).success).toBe(false);
  });

  it("takes the first price both oracles agree on as the reference, and buys nothing at that check", () => {
    const r = checkOrder(input({ reference: null, chainlink: { price: price("0.0505"), updatedAt: NOW - 90 }, supra: { price: price("0.0504"), updatedAt: NOW - 600 } }), params);
    expect(r.kind).toBe("hold");
    if (r.kind !== "hold") return;
    expect(r.status).toBe("reference-set");
    expect(r.reference).toEqual({ price: price("0.0505"), at: NOW });
    expect(r.decision.actions).toEqual([]);
    expect(r.decision.data).toMatchObject({ refPrice: "0.0505", triggerPrice: "0.049995", thresholdBps: "100" });
    expect(triggerPriceOf(price("0.0505"), 100)).toBe(price("0.049995"));
  });

  it("no reference while the oracles disagree or are stale", () => {
    const r = checkOrder(input({ reference: null, supra: { price: price("0.0530"), updatedAt: NOW - 600 } }), params);
    expect(r).toMatchObject({ kind: "hold", status: "oracle-gap", reference: null });
  });

  it("crossed with agreeing oracles: one swap of the order's amount on the better venue, with a non-zero minimum output", () => {
    const d = bought(decide(input(), params));
    const swap = swapOf(d);
    expect(swap.amountIn).toBe(usdc("1"));
    expect(swap.venue).toBe("v2");
    expect(swap.path).toBe(encodeV2Path(USDC, WHBAR_ADDRESS));
    expect(swap.expectedOut).toBe(whbar("0.42380807"));
    expect(swap.minOut).toBe((whbar("0.42380807") * 9900n) / 10_000n);
    expect(swap.minOut).toBeGreaterThan(0n);
    expect(d).toMatchObject({ verb: "buy", amount: usdc("1"), tokenId: "0.0.5449", venue: "v2" });
    expect(d.reason).toMatch(/1\.2% below the reference \(threshold 1\.0%\)/);
    // V1 when it gives more.
    const v1 = swapOf(bought(decide(input({ quotes: (amountIn) => ({ amountIn, v2: pool("0.40")(amountIn), v1: pool("0.42")(amountIn) }) }), params)));
    expect(v1.venue).toBe("v1");
    expect(v1.path).toBe(encodeV1Path([USDC, WHBAR_ADDRESS]));
    // Only the venue the rules allow (the host passes null for the other).
    expect(swapOf(bought(decide(input({ quotes: (amountIn) => ({ amountIn, v2: null, v1: pool("0.39")(amountIn) }) }), params))).venue).toBe("v1");
  });

  it("the vault's price floor: a minimum output never under it, and a pool under it holds the order (it watches again)", () => {
    // Half the pools' rate (the MCP's floor), × 1e18 per base unit in: 0.2119 and 0.1973 HBAR per USDC.
    const floors = { v2: 21_190_403n * 10n ** 12n, v1: 19_734_684n * 10n ** 12n };
    const swap = swapOf(bought(decide(input({ floors }), params)));
    expect(swap.minOut).toBeGreaterThanOrEqual((swap.amountIn * floors.v2) / 10n ** 18n);
    // The quote is above the floor but its 1 % slippage would go under it: the minimum output is the floor.
    const tight = { v2: (whbar("0.42") * 10n ** 18n) / 10n ** 6n, v1: floors.v1 };
    expect(swapOf(bought(decide(input({ floors: tight }), params))).minOut).toBe(whbar("0.42"));
    const held = decide(input({ floors, quotes: (amountIn) => ({ amountIn, v2: pool("0.20")(amountIn), v1: pool("0.19")(amountIn) }) }), params);
    expect(held).toMatchObject({ kind: "hold", status: "under-floor" });
    if (held.kind !== "hold") throw new Error("expected a hold");
    expect(held.decision.actions).toEqual([]);
    expect(held.decision.reason).toMatch(/under the vault's price floor of 0\.2119\d*; nothing done/);
    expect(DecisionMessageSchema.safeParse({ v: 1, type: "decision", turn: 1, decision: held.decision.verb, amount: null, tokenId: null, venue: null, reason: held.decision.reason, aiModel: null, aiReceiptHash: null, data: held.decision.data }).success).toBe(true);
  });

  it("exactly at the trigger fires; a hair above waits", () => {
    const trigger = triggerPriceOf(REFERENCE.price, 100);
    expect(decide(input({ chainlink: { price: trigger, updatedAt: NOW - 90 }, supra: { price: trigger, updatedAt: NOW } }), params).kind).toBe("buy");
    const above = decide(input({ chainlink: { price: trigger + 1n, updatedAt: NOW - 90 }, supra: { price: trigger, updatedAt: NOW } }), params);
    expect(above).toMatchObject({ kind: "hold", status: "watching" });
  });

  it("crossed but the oracles disagree, or one is stale or unreadable: nothing, with the reason", () => {
    const gap = decide(input({ supra: { price: price("0.0520"), updatedAt: NOW - 600 } }), params);
    expect(gap).toMatchObject({ kind: "hold", status: "oracle-gap" });
    expect(gap.kind === "hold" && gap.decision.reason).toMatch(/oracles differ by 4\.2% \(limit 3\.0%\)/);
    const stale = decide(input({ chainlink: { price: price("0.0499"), updatedAt: NOW - 4 * HOUR } }), params);
    expect(stale).toMatchObject({ kind: "hold", status: "stale-price" });
    expect(stale.kind === "hold" && stale.decision.reason).toMatch(/Chainlink price is 4\.0 h old/);
    expect(decide(input({ supra: { price: price("0.0499"), updatedAt: NOW - 4 * HOUR } }), params)).toMatchObject({ status: "stale-price" });
    expect(decide(input({ chainlink: null }), params)).toMatchObject({ status: "oracle-unreadable" });
    expect(decide(input({ supra: null }), params)).toMatchObject({ status: "oracle-unreadable" });
    for (const r of [gap, stale]) expect(r.kind === "hold" && r.decision.actions).toEqual([]);
  });

  it("never compares the pool with the oracles (the test pool is ~47 times off): it still buys", () => {
    // 1 USDC buys 0.42 HBAR in the pool, while the oracles say 1 USDC = ~20 HBAR.
    expect(decide(input(), params).kind).toBe("buy");
  });

  it("nothing when no venue quotes, when V1 and V2 are far apart, or when the day cap cannot take the order", () => {
    expect(decide(input({ quotes: (amountIn) => ({ amountIn, v2: null, v1: null }) }), params)).toMatchObject({ status: "no-quote" });
    expect(decide(input({ quotes: (amountIn) => ({ amountIn, v2: pool("0.42")(amountIn), v1: pool("0.30")(amountIn) }) }), params)).toMatchObject({ status: "venue-gap" });
    expect(decide(input({ trading: { token: USDC, tokenId: "0.0.5449", tokenOut: WHBAR_ADDRESS, amount: usdc("1"), remaining: usdc("0.5") } }), params)).toMatchObject({ status: "cap-used" });
  });

  it("ends at its date: a stop, nothing bought, even when crossed", () => {
    const r = decide(input({ now: NOW + 2 * 86_400 }), params);
    expect(r).toMatchObject({ kind: "hold", status: "ended" });
    expect(r.kind === "hold" && r.decision.verb).toBe("stop");
  });

  it("writes reasons and data the journal accepts", () => {
    const outcomes = [
      decide(input(), params),
      decide(input({ reference: null }), params),
      decide(input({ supra: { price: price("0.0520"), updatedAt: NOW - 600 } }), params),
      decide(input({ chainlink: { price: price("0.0510"), updatedAt: NOW - 90 }, supra: { price: price("0.0510"), updatedAt: NOW } }), params),
      decide(input({ now: NOW + 3 * 86_400 }), params),
    ];
    for (const r of outcomes) {
      const d = r.decision;
      expect(detectUnsafeText(d.reason)).toEqual([]);
      const message = { v: 1, type: "decision", turn: 1, decision: d.verb, amount: d.amount?.toString() ?? null, tokenId: d.tokenId, venue: d.venue === null ? null : d.venue === "v2" ? "saucerswap-v2" : "saucerswap-v1", reason: d.reason, aiModel: null, aiReceiptHash: null, data: d.data };
      expect(DecisionMessageSchema.safeParse(message).success).toBe(true);
    }
  });
});
