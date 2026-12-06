import { parseUnits, toLongZeroAddress } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { AGENT_VAULT_ABI, CHAINLINK_AGGREGATOR_ABI, SAUCERSWAP_QUOTER_V2_ABI, SAUCERSWAP_ROUTER_V1_ABI, SUPRA_PUSH_ABI } from "../src/abi.ts";
import type { Address } from "../src/chain/evm.ts";
import { formatPrice, gapBps, readChainlinkLatest, readSupra, toPrice18 } from "../src/chain/oracles.ts";
import { createChainlinkHistory, rangeVolatilityBps, timeWeightedAverage } from "../src/chain/priceHistory.ts";
import { encodeV1Path, encodeV2Path, quoteV1, quoteV2, WHBAR_ADDRESS } from "../src/chain/saucerswap.ts";
import { readTokenWindow, readVaultState } from "../src/chain/vault.ts";
import { fakeEthCall, FakeRevert } from "./fakeChain.ts";

const NOW = 1_796_319_600;
const CHAINLINK: Address = "0x59bc155eb6c6c415fe43255af66ecf0523c92b4a";
const SUPRA: Address = "0x6cd59830aad978446e6cc7f6cc173af7656fb917";
const QUOTER: Address = "0x00000000000000000000000000000000001535b2";
const ROUTER_V1: Address = "0x0000000000000000000000000000000000004b40";
const USDC = toLongZeroAddress("0.0.5449");

/** A Chainlink feed in phase 1 with `count` rounds, 5 minutes apart, the last one at NOW. */
function chainlinkFeed(count: number, priceOf: (n: number) => bigint) {
  const phase = 1n << 64n;
  const round = (n: bigint) => {
    if (n < 1n || n > BigInt(count)) throw new FakeRevert("no such round");
    const at = BigInt(NOW - (count - Number(n)) * 300);
    return [phase | n, priceOf(Number(n)), at, at, phase | n] as const;
  };
  return {
    abi: CHAINLINK_AGGREGATOR_ABI,
    functions: {
      decimals: () => 8,
      latestRoundData: () => round(BigInt(count)),
      getRoundData: (id: bigint) => round(id & ((1n << 64n) - 1n)),
    },
  };
}

describe("oracles", () => {
  it("reads Chainlink (8 decimals) and Supra (18 decimals, time in ms) on one 18-decimal scale", async () => {
    const ethCall = fakeEthCall({
      [CHAINLINK]: chainlinkFeed(10, () => 5_036_552n),
      [SUPRA]: { abi: SUPRA_PUSH_ABI, functions: { getSvalue: (pair: bigint) => (pair === 432n ? [1n, 18n, 1_796_316_345_145n, parseUnits("0.051317", 18)] : [0n, 0n, 0n, 0n]) } },
    });
    const c = await readChainlinkLatest(ethCall, CHAINLINK);
    expect(c.price).toBe(parseUnits("0.05036552", 18));
    expect(c.updatedAt).toBe(NOW);
    const s = await readSupra(ethCall, SUPRA);
    expect(s.price).toBe(parseUnits("0.051317", 18));
    expect(s.updatedAt).toBe(1_796_316_345);
    // Test S9: Supra was 1.89 % above Chainlink.
    expect(gapBps(s.price, c.price)).toBe(188);
    await expect(readSupra(ethCall, SUPRA, 1n)).rejects.toThrow(/no price/);
  });

  it("rescales and formats prices", () => {
    expect(toPrice18(5_036_552n, 8)).toBe(50_365_520_000_000_000n);
    expect(toPrice18(10n ** 20n, 20)).toBe(10n ** 18n);
    expect(formatPrice(parseUnits("0.05036552", 18))).toBe("0.05036552");
    expect(formatPrice(parseUnits("2", 18))).toBe("2");
  });
});

describe("Chainlink round history", () => {
  it("samples 7 days in a few refreshes, reads only new rounds afterwards, and stays in its phase", async () => {
    const count = 2400; // more than 7 days of 5-minute rounds
    const ethCall = fakeEthCall({ [CHAINLINK]: chainlinkFeed(count, (n) => 5_000_000n + BigInt(n)) });
    const history = createChainlinkHistory({ ethCall, aggregator: CHAINLINK });
    const first = await history.refresh(NOW);
    expect(first.reads).toBeLessThanOrEqual(48);
    const span1 = first.samples.at(-1)!.at - first.samples[0]!.at;
    expect(span1).toBeGreaterThanOrEqual(3 * 86_400);
    const second = await history.refresh(NOW);
    const span2 = second.samples.at(-1)!.at - second.samples[0]!.at;
    expect(span2).toBeGreaterThanOrEqual(7 * 86_400 - 2 * 3600);
    expect(second.samples.every((s, i, all) => i === 0 || all[i - 1]!.at <= s.at)).toBe(true);
    const third = await history.refresh(NOW);
    expect(third.reads).toBe(0);
  });

  it("reads a round again after a failed read: one relay error does not cut the history for good", async () => {
    const count = 2400;
    const feed = chainlinkFeed(count, (n) => 5_000_000n + BigInt(n));
    let failing: bigint | null = null;
    let failures = 0;
    const flaky = {
      ...feed,
      functions: {
        ...feed.functions,
        // The relay fails once on the 6th round the walk asks for (a rate limit), then answers.
        getRoundData: (id: bigint) => {
          const n = id & ((1n << 64n) - 1n);
          if (failing === null && failures === 0 && n < BigInt(count) - 400n) failing = n;
          if (n === failing && failures === 0) {
            failures++;
            throw new Error("429 Too Many Requests");
          }
          return feed.functions.getRoundData(id);
        },
      },
    };
    const history = createChainlinkHistory({ ethCall: fakeEthCall({ [CHAINLINK]: flaky }), aggregator: CHAINLINK });
    const first = await history.refresh(NOW);
    expect(failures).toBe(1);
    const cut = first.samples.at(-1)!.at - first.samples[0]!.at;
    expect(cut).toBeLessThan(3 * 86_400);
    // The next refreshes read the failed round again and walk on: the full 7 days come back.
    await history.refresh(NOW);
    const third = await history.refresh(NOW);
    expect(third.samples.at(-1)!.at - third.samples[0]!.at).toBeGreaterThanOrEqual(7 * 86_400 - 2 * 3600);
  });

  it("stops at the first round of the phase", async () => {
    const ethCall = fakeEthCall({ [CHAINLINK]: chainlinkFeed(30, () => 5_000_000n) });
    const history = createChainlinkHistory({ ethCall, aggregator: CHAINLINK });
    const r = await history.refresh(NOW);
    expect(r.samples.length).toBeGreaterThanOrEqual(1);
    expect(r.samples[0]!.at).toBeGreaterThanOrEqual(NOW - 30 * 300);
  });

  it("computes a time-weighted average and the 24 h range", () => {
    const avg = timeWeightedAverage([{ price: 1n, at: 100 }, { price: 3n, at: 200 }], 100, 300);
    expect(avg).toEqual({ average: 2n, coveredSeconds: 200 });
    // A sample before the window starts the integral at `from`.
    const from = timeWeightedAverage([{ price: 10n, at: 0 }, { price: 20n, at: 150 }], 100, 200);
    expect(from).toEqual({ average: 15n, coveredSeconds: 100 });
    expect(timeWeightedAverage([], 0, 10)).toBeNull();
    expect(rangeVolatilityBps([{ price: 95n, at: 0 }, { price: 105n, at: 1 }])).toBe(1000);
    expect(rangeVolatilityBps([{ price: 95n, at: 0 }])).toBeNull();
  });
});

describe("SaucerSwap", () => {
  it("encodes the V2 path as token, 3-byte fee, token, and the V1 path as packed tokens", () => {
    expect(WHBAR_ADDRESS).toBe("0x0000000000000000000000000000000000003ad2");
    expect(encodeV2Path(USDC, WHBAR_ADDRESS)).toBe(`${USDC}000bb8${WHBAR_ADDRESS.slice(2)}`);
    expect((encodeV2Path(USDC, WHBAR_ADDRESS).length - 2) / 2).toBe(43);
    expect(encodeV1Path([USDC, WHBAR_ADDRESS])).toBe(`${USDC}${WHBAR_ADDRESS.slice(2)}`);
  });

  it("quotes V2 and V1, and gives null on a revert or a zero quote", async () => {
    const ethCall = fakeEthCall({
      [QUOTER]: {
        abi: SAUCERSWAP_QUOTER_V2_ABI,
        functions: {
          quoteExactInput: (path: string, amountIn: bigint) => {
            expect(path).toBe(encodeV2Path(USDC, WHBAR_ADDRESS));
            if (amountIn === 7n) throw new FakeRevert("no liquidity");
            return [(amountIn * 42_380_807n) / 1_000_000n, [], [], 0n];
          },
        },
      },
      [ROUTER_V1]: {
        abi: SAUCERSWAP_ROUTER_V1_ABI,
        functions: { getAmountsOut: (amountIn: bigint, path: readonly string[]) => [amountIn, path.length === 2 && amountIn !== 9n ? (amountIn * 39_469_369n) / 1_000_000n : 0n] },
      },
    });
    expect(await quoteV2(ethCall, QUOTER, USDC, WHBAR_ADDRESS, 1_000_000n)).toBe(42_380_807n);
    expect(await quoteV1(ethCall, ROUTER_V1, USDC, WHBAR_ADDRESS, 1_000_000n)).toBe(39_469_369n);
    expect(await quoteV2(ethCall, QUOTER, USDC, WHBAR_ADDRESS, 7n)).toBeNull();
    expect(await quoteV1(ethCall, ROUTER_V1, USDC, WHBAR_ADDRESS, 9n)).toBeNull();
  });
});

describe("vault reads", () => {
  it("reads the state and a token's window", async () => {
    const VAULT: Address = "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4";
    const ethCall = fakeEthCall({
      [VAULT]: {
        abi: AGENT_VAULT_ABI,
        functions: {
          owner: () => "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4",
          agent: () => "0x0000000000000000000000000000000000000000",
          guardian: () => "0x0000000000000000000000000000000000000000",
          paused: () => false,
          killed: () => false,
          endsAt: () => 1_796_947_200n,
          isStopped: () => false,
          policyOf: () => "0x84DBE720533A2BBEB14259414747F32023ED52FA10201837D07C0E7729AD809C",
          limitOf: () => [true, 2_000_000n, 500_000n],
          spentInWindow: () => 500_000n,
          remainingInWindow: () => 1_500_000n,
        },
      },
    });
    const state = await readVaultState(ethCall, VAULT);
    expect(state).toEqual({
      owner: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      agent: "0x0000000000000000000000000000000000000000",
      guardian: "0x0000000000000000000000000000000000000000",
      paused: false,
      killed: false,
      endsAt: 1_796_947_200,
      isStopped: false,
      policy: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
    });
    expect(await readTokenWindow(ethCall, VAULT, USDC)).toEqual({ listed: true, dailyCap: 2_000_000n, maxPerOp: 500_000n, spent: 500_000n, remaining: 1_500_000n });
  });
});

describe("Chainlink round history: the stride (launch check of 6/12, LAUNCH-1)", () => {
  it("estimates the time between rounds over many rounds: a 90 s last gap does not thin 7 days to 10 samples", async () => {
    // Rounds about 850 s apart, as on testnet, but the last one came 90 s after the one before.
    const count = 800;
    const phase = 1n << 64n;
    const at = (n: number) => (n === count ? NOW : NOW - 90 - (count - 1 - n) * 850);
    const round = (n: bigint) => {
      if (n < 1n || n > BigInt(count)) throw new FakeRevert("no such round");
      const t = BigInt(at(Number(n)));
      return [phase | n, 5_000_000n, t, t, phase | n] as const;
    };
    const ethCall = fakeEthCall({ [CHAINLINK]: { abi: CHAINLINK_AGGREGATOR_ABI, functions: { decimals: () => 8, latestRoundData: () => round(BigInt(count)), getRoundData: (id: bigint) => round(id & ((1n << 64n) - 1n)) } } });
    const history = createChainlinkHistory({ ethCall, aggregator: CHAINLINK });
    const first = await history.refresh(NOW);
    // Smart DCA+ needs 12 samples and 72 h: the first refresh after a restart has both.
    expect(first.samples.length).toBeGreaterThanOrEqual(12);
    expect(first.samples.at(-1)!.at - first.samples[0]!.at).toBeGreaterThanOrEqual(72 * 3600);
    expect(first.reads).toBeLessThanOrEqual(48);
  });
});
