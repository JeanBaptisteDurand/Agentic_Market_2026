import { describe, expect, it } from "vitest";
import { canonicalJson } from "@am/sdk";
import { formatUnitsShort, impliedPrice18, takeSnapshot } from "../src/snapshot.ts";
import { clock, fakeChain, testnetState } from "./helpers.ts";

describe("the snapshot's facts", () => {
  it("reads both oracles with their age, both venues, and derives the pool-versus-market and V1-V2 gaps", async () => {
    const c = clock();
    const { facts, takenAt } = await takeSnapshot(fakeChain(testnetState(c.t)), { now: c.now });
    expect(takenAt).toBe(Math.floor(c.t / 1000));
    expect(facts.chainlinkHbarUsd).toMatchObject({ status: "ok", usd: "0.0502", ageSeconds: 240, reason: null, source: { call: "latestRoundData()", decimals: 8 } });
    expect(facts.supraHbarUsd).toMatchObject({ status: "ok", usd: "0.050095", ageSeconds: 600, source: { pair: 432 } });
    expect(facts.oracleGap.bps).toBe(20); // |0.050095 − 0.0502| / 0.0502
    expect(facts.saucerswapV2).toMatchObject({ status: "ok", amountIn: "1", tokenIn: "0.0.5449", tokenOut: "0.0.15058", hbarOut: "0.42553191", impliedHbarUsd: "2.35000003" });
    expect(facts.saucerswapV2.source.path).toMatch(/^0x0{36}1549000bb80{36}3ad2$/);
    expect(facts.saucerswapV1).toMatchObject({ status: "ok", hbarOut: "0.394" });
    // the testnet trap: the pool prices HBAR ≈ 47 times above the oracle
    expect(facts.poolVsMarket).toEqual({ ratio: "46.81", venue: "v2", reference: "chainlink", reason: null });
    expect(facts.v1VsV2).toEqual({ gapBps: 740, moreHbar: "v2", reason: null });
    // signable: canonical JSON (no float anywhere)
    expect(() => canonicalJson(facts)).not.toThrow();
  });

  it("reports a stale oracle as stale with its age, and never derives a number from it", async () => {
    const c = clock();
    const state = testnetState(c.t);
    state.chainlink = { price: 5_020_000n, updatedAt: Math.floor(c.t / 1000) - 5 * 3600 };
    const { facts } = await takeSnapshot(fakeChain(state), { now: c.now });
    expect(facts.chainlinkHbarUsd).toMatchObject({ status: "stale", usd: "0.0502", ageSeconds: 18_000, maxAgeSeconds: 10_800 });
    expect(facts.chainlinkHbarUsd.reason).toMatch(/18000 s old/);
    expect(facts.oracleGap).toEqual({ bps: null, reason: "both oracle prices must be fresh to compare them" });
    // the market reference falls back to the fresh one (Supra), and says so
    expect(facts.poolVsMarket).toMatchObject({ venue: "v2", reference: "supra" });
  });

  it("reports a missing oracle or venue as missing, with null values and the reason, never invented", async () => {
    const c = clock();
    const state = testnetState(c.t);
    state.chainlink = "revert";
    state.supra = { price: 0n, updatedAt: Math.floor(c.t / 1000) };
    state.v2 = "revert";
    const { facts } = await takeSnapshot(fakeChain(state), { now: c.now });
    expect(facts.chainlinkHbarUsd).toMatchObject({ status: "missing", usd: null, updatedAt: null, ageSeconds: null });
    expect(facts.chainlinkHbarUsd.reason).toBe("the contract reverted");
    expect(facts.supraHbarUsd).toMatchObject({ status: "missing", usd: null, reason: "the oracle returned no price" });
    expect(facts.saucerswapV2).toMatchObject({ status: "missing", hbarOut: null, impliedHbarUsd: null, reason: "the contract reverted" });
    expect(facts.saucerswapV1.status).toBe("ok");
    expect(facts.poolVsMarket).toEqual({ ratio: null, venue: null, reference: null, reason: "no fresh oracle price" });
    expect(facts.v1VsV2).toEqual({ gapBps: null, moreHbar: null, reason: "both venues must quote to compare them" });
  });

  it("blames a relay outage on the relay and a zero quote on the venue, never one for the other", async () => {
    const c = clock();
    const state = testnetState(c.t);
    state.v2 = "down";
    state.v1 = 0n;
    state.supra = "down";
    const { facts } = await takeSnapshot(fakeChain(state), { now: c.now });
    expect(facts.saucerswapV2).toMatchObject({ status: "missing", hbarOut: null, reason: "the read failed: no JSON-RPC relay answered" });
    expect(facts.saucerswapV1).toMatchObject({ status: "missing", hbarOut: null, reason: "the venue quoted nothing" });
    expect(facts.supraHbarUsd).toMatchObject({ status: "missing", reason: "the read failed: no JSON-RPC relay answered" });
    expect(facts.chainlinkHbarUsd.status).toBe("ok");
    expect(facts.poolVsMarket).toMatchObject({ ratio: null, reason: "no venue quoted" });
  });

  it("bounds every read in time: a relay that never answers is reported as timed out", async () => {
    const c = clock();
    const state = testnetState(c.t);
    state.chainlink = "hang";
    state.v1 = "hang";
    // the two hanging reads never settle: without the bound this snapshot would hang until the
    // test's own timeout, so its answer proves the bound (no wall-clock upper bound, which a slow
    // runner could miss); it never comes before the read limit
    const started = Date.now();
    const { facts } = await takeSnapshot(fakeChain(state), { now: c.now, limits: { readTimeoutMs: 50 } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(facts.chainlinkHbarUsd).toMatchObject({ status: "missing", reason: "the read timed out" });
    expect(facts.saucerswapV1).toMatchObject({ status: "missing", reason: "the read timed out" });
    expect(facts.supraHbarUsd.status).toBe("ok");
  });

  it("computes the implied price and short decimals exactly", () => {
    expect(impliedPrice18(1_000_000n, 50_000_000n)).toBe(2n * 10n ** 18n);
    expect(formatUnitsShort(42_553_191n, 8)).toBe("0.42553191");
    expect(formatUnitsShort(1_000_000n, 6)).toBe("1");
    expect(formatUnitsShort(123_456_789n, 8, 4)).toBe("1.2346");
  });
});
