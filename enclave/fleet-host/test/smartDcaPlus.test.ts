import { DecisionMessageSchema, detectUnsafeText, parseUnits, toLongZeroAddress } from "@am/sdk";
import { describe, expect, it } from "vitest";
import {
  decide,
  finishBuy,
  planBuy,
  poolSample,
  SMART_DCA_PLUS,
  SmartDcaPlusParamsSchema,
  type DcaInput,
  type PoolSample,
  type VenueQuotes,
} from "../recipes/smartDcaPlus.ts";
import type { Decision, SwapAction } from "../recipes/types.ts";
import { encodeV1Path, encodeV2Path, WHBAR_ADDRESS } from "../src/chain/saucerswap.ts";

const params = SmartDcaPlusParamsSchema.parse({});
const NOW = 1_796_319_600; // 2026-12-03 17:40 UTC, the time of test S9
const HOUR = 3600;
const USDC = toLongZeroAddress("0.0.5449");
const price = (usd: string) => parseUnits(usd, 18);
const usdc = (amount: string) => parseUnits(amount, 6);
const whbar = (amount: string) => parseUnits(amount, 8);

/** 7 days of Chainlink samples every 2 hours around `usd`, alternating ±0.4 %. */
function history(usd: string): { price: bigint; at: number }[] {
  const mid = price(usd);
  return Array.from({ length: 84 }, (_, i) => ({ at: NOW - 7 * 86_400 + i * 2 * HOUR, price: i % 2 === 0 ? (mid * 1004n) / 1000n : (mid * 996n) / 1000n }));
}

/** A pool that gives `hbarPerUsdc` WHBAR per USDC, linearly (the test pool is ~47x off the market). */
const pool = (hbarPerUsdc: string) => (amountIn: bigint) => (amountIn * whbar(hbarPerUsdc)) / 10n ** 6n;

function input(overrides: Partial<DcaInput> = {}): DcaInput {
  return {
    now: NOW,
    endsAt: NOW + 7 * 86_400,
    chainlink: { price: price("0.05036552"), updatedAt: NOW - 92 },
    supra: { price: price("0.051317"), updatedAt: NOW - 54 * 60 },
    history: history("0.0520"),
    trading: { token: USDC, tokenId: "0.0.5449", tokenOut: WHBAR_ADDRESS, maxPerOp: usdc("0.50"), remaining: usdc("2") },
    // Test S9: 1 USDC → 0.42380807 HBAR on V2, 0.39469369 HBAR on V1.
    quotes: (amountIn) => ({ amountIn, v2: pool("0.42380807")(amountIn), v1: pool("0.39469369")(amountIn) }),
    ...overrides,
  };
}

const swapOf = (d: Decision): SwapAction => {
  expect(d.actions).toHaveLength(1);
  const action = d.actions[0]!;
  if (action.fn !== "swap") throw new Error(`expected a swap, got ${action.fn}`);
  return action;
};

describe("Smart DCA+ recipe", () => {
  it("may call only swap and topUp on the vault", () => {
    expect(SMART_DCA_PLUS.allowedVaultFunctions).toEqual(["swap", "topUp"]);
    expect(params.maxPriceAgeSeconds).toBe(3 * HOUR);
    expect(params.maxOracleGapBps).toBe(300);
  });

  it("buys when HBAR is below its 7-day average, on the venue that gives more", () => {
    const d = decide(input(), params);
    expect(d.verb).toBe("buy");
    const swap = swapOf(d);
    expect(swap.venue).toBe("v2");
    expect(d.venue).toBe("v2");
    expect(d.tokenId).toBe("0.0.5449");
    expect(swap.tokenIn).toBe(USDC);
    expect(swap.tokenOut).toBe(WHBAR_ADDRESS);
    expect(swap.path).toBe(encodeV2Path(USDC, WHBAR_ADDRESS));
    expect(d.reason).toMatch(/below its 7-day average/);
    expect(d.reason).toMatch(/V2 gives 7\.\d% more HBAR than V1/);
  });

  it("buys on V1 when V1 gives more", () => {
    const d = decide(input({ quotes: (amountIn) => ({ amountIn, v2: pool("0.39")(amountIn), v1: pool("0.42")(amountIn) }) }), params);
    const swap = swapOf(d);
    expect(swap.venue).toBe("v1");
    expect(swap.path).toBe(encodeV1Path([USDC, WHBAR_ADDRESS]));
  });

  it("uses the only venue that quotes", () => {
    const d = decide(input({ quotes: (amountIn) => ({ amountIn, v2: null, v1: pool("0.40")(amountIn) }) }), params);
    expect(swapOf(d).venue).toBe("v1");
    expect(d.reason).toMatch(/only V1 quoted/);
  });

  it("puts a minimum output (slippage bound) on every swap", () => {
    const swap = swapOf(decide(input(), params));
    expect(swap.minOut).toBeGreaterThan(0n);
    expect(swap.minOut).toBe((swap.expectedOut * 9900n) / 10_000n);
    const tight = SmartDcaPlusParamsSchema.parse({ slippageBps: 25 });
    const swap2 = swapOf(decide(input(), tight));
    expect(swap2.minOut).toBe((swap2.expectedOut * 9975n) / 10_000n);
  });

  it("refuses when Chainlink is older than 3 h", () => {
    const d = decide(input({ chainlink: { price: price("0.0503"), updatedAt: NOW - 3 * HOUR - 1 } }), params);
    expect(d.actions).toEqual([]);
    expect(d.verb).toBe("skip");
    expect(d.reason).toMatch(/Chainlink price is 3\.0 h old/);
  });

  it("refuses when Supra is older than 3 h", () => {
    const d = decide(input({ supra: { price: price("0.0503"), updatedAt: NOW - 4 * HOUR } }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/Supra price is 4\.0 h old/);
  });

  it("refuses when the two oracles differ by more than 3 %", () => {
    const over = decide(input({ supra: { price: price("0.05036552") * 1031n / 1000n, updatedAt: NOW } }), params);
    expect(over.actions).toEqual([]);
    expect(over.reason).toMatch(/oracles differ by 3\.1%/);
    const under = decide(input({ supra: { price: price("0.05036552") * 1029n / 1000n, updatedAt: NOW } }), params);
    expect(under.verb).toBe("buy");
  });

  it("refuses when an oracle cannot be read", () => {
    expect(decide(input({ chainlink: null }), params).actions).toEqual([]);
    expect(decide(input({ supra: null }), params).actions).toEqual([]);
  });

  it("waits when HBAR is not cheaper than usual", () => {
    const d = decide(input({ history: history("0.0490") }), params);
    expect(d.verb).toBe("wait");
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/above its 7-day average/);
  });

  it("does nothing without enough price history", () => {
    const short = history("0.0520").slice(-10);
    const d = decide(input({ history: short }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/of price history/);
  });

  it("does nothing when the 24 h range is too wide, and halves the size when it is wide", () => {
    const wild = history("0.0520").map((s, i) => (s.at > NOW - 86_400 && i % 2 === 0 ? { ...s, price: (s.price * 120n) / 100n } : s));
    const tooWide = decide(input({ history: wild }), params);
    expect(tooWide.actions).toEqual([]);
    expect(tooWide.reason).toMatch(/24 h price range/);

    const calm = planBuy(input(), params);
    const wide = planBuy(input({ history: history("0.0520").map((s, i) => (s.at > NOW - 86_400 && i % 2 === 0 ? { ...s, price: (s.price * 1100n) / 1000n } : s)) }), params);
    if (calm.kind !== "buy" || wide.kind !== "buy") throw new Error("expected two buy plans");
    expect(wide.facts.volFactorBps).toBeLessThan(10_000);
    expect(wide.facts.volFactorBps).toBeGreaterThanOrEqual(5000);
  });

  it("sizes by price, and never above the per-operation maximum nor the day's remainder", () => {
    const small = planBuy(input({ chainlink: { price: price("0.0515"), updatedAt: NOW }, supra: { price: price("0.0515"), updatedAt: NOW } }), params);
    const big = planBuy(input({ chainlink: { price: price("0.0480"), updatedAt: NOW }, supra: { price: price("0.0480"), updatedAt: NOW } }), params);
    if (small.kind !== "buy" || big.kind !== "buy") throw new Error("expected two buy plans");
    expect(big.amount).toBeGreaterThan(small.amount);
    expect(big.amount).toBeLessThanOrEqual(usdc("0.50"));
    const crash = planBuy(
      input({ chainlink: { price: price("0.0400"), updatedAt: NOW }, supra: { price: price("0.0400"), updatedAt: NOW }, history: history("0.0520") }),
      SmartDcaPlusParamsSchema.parse({ calmVolatilityBps: 10_000, highVolatilityBps: 10_000 }),
    );
    if (crash.kind !== "buy") throw new Error("expected a buy plan");
    expect(crash.amount).toBe(usdc("0.50"));
    const nearlyDone = planBuy(input({ trading: { ...input().trading, remaining: usdc("0.12") } }), params);
    if (nearlyDone.kind !== "buy") throw new Error("expected a buy plan");
    expect(nearlyDone.amount).toBeLessThanOrEqual(usdc("0.12"));
  });

  it("waits when the day's cap is used up", () => {
    const d = decide(input({ trading: { ...input().trading, remaining: 0n } }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/cap is used up/);
  });

  it("stops after the rules' end date", () => {
    const d = decide(input({ endsAt: NOW }), params);
    expect(d.verb).toBe("stop");
    expect(d.actions).toEqual([]);
  });

  it("never compares the pool with an oracle: a pool 47 times off the market still trades", () => {
    // The oracles say 0.0504 USD per HBAR; the test pool gives 0.42 HBAR per USDC (≈ 2.36 USD per HBAR).
    const d = decide(input(), params);
    expect(d.verb).toBe("buy");
    // And the same decision with a pool at the market price: the pool's level changes nothing.
    const fair = decide(input({ quotes: (amountIn) => ({ amountIn, v2: pool("19.85")(amountIn), v1: pool("19.0")(amountIn) }) }), params);
    expect(fair.verb).toBe("buy");
    expect(swapOf(fair).amountIn).toBe(swapOf(d).amountIn);
  });

  it("compares the pool with itself: V1 against V2, and the venue against its recent quotes", () => {
    const apart = decide(input({ quotes: (amountIn) => ({ amountIn, v2: pool("0.42")(amountIn), v1: pool("0.30")(amountIn) }) }), params);
    expect(apart.actions).toEqual([]);
    expect(apart.reason).toMatch(/V1 and V2 quotes differ by/);

    const steady: PoolSample[] = [1, 2, 3].map((h) => poolSample("v2", usdc("1"), whbar("0.4238"), NOW - h * HOUR));
    expect(decide(input({ poolHistory: steady }), params).verb).toBe("buy");
    const moved: PoolSample[] = [1, 2, 3].map((h) => poolSample("v2", usdc("1"), whbar("0.30"), NOW - h * HOUR));
    const drift = decide(input({ poolHistory: moved }), params);
    expect(drift.actions).toEqual([]);
    expect(drift.reason).toMatch(/pool moved/);
  });

  it("the vault's price floor: a minimum output never under it, and no buy when the pool pays under it", () => {
    const floors = { v2: 21_190_403n * 10n ** 12n, v1: 19_734_684n * 10n ** 12n };
    const d = decide(input({ floors }), params);
    const swap = swapOf(d);
    expect(swap.minOut).toBeGreaterThanOrEqual((swap.amountIn * floors.v2) / 10n ** 18n);
    // A floor just under the quote: 1 % of slippage would pass under it, so the minimum is the floor.
    const tight = { v2: (whbar("0.42") * 10n ** 18n) / 10n ** 6n };
    const tightSwap = swapOf(decide(input({ floors: tight }), params));
    expect(tightSwap.minOut).toBe((tightSwap.amountIn * tight.v2) / 10n ** 18n);
    // Both pools at 40 % of their rate: under the floor, no buy, with the reason.
    const under = decide(input({ floors, quotes: (amountIn) => ({ amountIn, v2: pool("0.17")(amountIn), v1: pool("0.16")(amountIn) }) }), params);
    expect(under.actions).toEqual([]);
    expect(under.verb).toBe("skip");
    expect(under.reason).toMatch(/V2 pool gives [\d.]+ HBAR for [\d.]+ USDC, under the vault's price floor of [\d.]+; nothing done/);
    expect(detectUnsafeText(under.reason)).toEqual([]);
  });

  it("does nothing when no venue quotes", () => {
    const d = decide(input({ quotes: (amountIn) => ({ amountIn, v2: null, v1: null }) }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/Neither SaucerSwap V1 nor V2/);
  });

  it("refuses quotes made for another amount", () => {
    const plan = planBuy(input(), params);
    if (plan.kind !== "buy") throw new Error("expected a buy plan");
    const quotes: VenueQuotes = { amountIn: plan.amount + 1n, v2: 1n, v1: 1n };
    expect(() => finishBuy(plan, quotes, params, input().trading, [], NOW)).toThrow(/planned amount/);
  });

  it("writes reasons and data the journal accepts (filtered words, short tokens)", () => {
    const cases: Partial<DcaInput>[] = [
      {},
      { chainlink: null },
      { chainlink: { price: price("0.05"), updatedAt: NOW - 5 * HOUR } },
      { supra: { price: price("0.06"), updatedAt: NOW } },
      { history: history("0.0490") },
      { history: history("0.0520").slice(-5) },
      { trading: { ...input().trading, remaining: 0n } },
      { endsAt: NOW - 1 },
      { quotes: (amountIn) => ({ amountIn, v2: null, v1: null }) },
      { quotes: (amountIn) => ({ amountIn, v2: pool("0.42")(amountIn), v1: pool("0.2")(amountIn) }) },
    ];
    for (const c of cases) {
      const d = decide(input(c), params);
      expect(detectUnsafeText(d.reason), d.reason).toEqual([]);
      expect(d.reason.length).toBeLessThanOrEqual(200);
      const message = {
        v: 1,
        type: "decision",
        turn: 1,
        decision: d.verb,
        amount: d.amount === null ? null : d.amount.toString(),
        tokenId: d.tokenId,
        venue: d.venue === null ? null : d.venue === "v2" ? "saucerswap-v2" : "saucerswap-v1",
        reason: d.reason,
        aiModel: null,
        aiReceiptHash: null,
        data: d.data,
      };
      const parsed = DecisionMessageSchema.safeParse(message);
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    }
  });

  it("rejects params outside their bounds", () => {
    expect(SmartDcaPlusParamsSchema.safeParse({ maxOracleGapBps: 5000 }).success).toBe(false);
    expect(SmartDcaPlusParamsSchema.safeParse({ slippageBps: 0 }).success).toBe(false);
    expect(SmartDcaPlusParamsSchema.safeParse({ unknown: 1 }).success).toBe(false);
  });
});

describe("Smart DCA+ skip reasons (launch check of 6/12, LAUNCH-1)", () => {
  it("names the condition that failed: enough hours of history but too few samples", () => {
    // 6 samples over 7 days (and the latest): 150 h covered, more than the 72 h needed, but 7 samples, not 12.
    const sparse = history("0.0520").filter((_, i) => i % 14 === 0);
    const d = decide(input({ history: sparse }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/^Only 7 price samples in 7 days \(need 12\)/);
    expect(d.reason).not.toMatch(/of price history/);
  });
});
