import { AlertMessageSchema, DecisionMessageSchema, detectUnsafeText, parseUnits } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { decide, SENTINEL, SentinelParamsSchema, type SentinelInput, type WatchedVault } from "../recipes/sentinel.ts";
import { getRecipe, isAllowedVaultFunction, RECIPES } from "../recipes/index.ts";
import type { Address } from "../src/chain/evm.ts";

const params = SentinelParamsSchema.parse({});
const NOW = 1_796_319_600;
const price = (usd: string) => parseUnits(usd, 18);
const usdc = (amount: string) => parseUnits(amount, 6);
const HBAR = 100_000_000n;

const vault = (n: number): Address => `0x${n.toString(16).padStart(40, "0")}`;

function watched(n: number, overrides: Partial<WatchedVault> = {}): WatchedVault {
  return {
    name: `dca-${n}`,
    account: `0.0.70195${n}1`,
    vault: vault(0x1000 + n),
    paused: false,
    killed: false,
    dailyCap: usdc("2"),
    spent: usdc("0.5"),
    previous: { spent: usdc("0.5"), at: NOW - 300 },
    hbarTinybars: 24n * HBAR,
    ...overrides,
  };
}

function input(overrides: Partial<SentinelInput> = {}): SentinelInput {
  return {
    now: NOW,
    chainlink: { price: price("0.05036552"), updatedAt: NOW - 92 },
    supra: { price: price("0.051317"), updatedAt: NOW - 3240 },
    test: false,
    watched: [watched(1), watched(2)],
    ...overrides,
  };
}

describe("Sentinel recipe", () => {
  it("may call only pause (I17)", () => {
    expect(SENTINEL.allowedVaultFunctions).toEqual(["pause"]);
    for (const fn of ["swap", "topUp", "pay", "requestLarge", "unpause", "kill", "setGuardian"]) {
      expect(isAllowedVaultFunction(SENTINEL, fn)).toBe(false);
    }
    expect(SENTINEL.usesAi).toBe(false);
    expect(getRecipe("sentinel")).toBe(RECIPES.sentinel);
    expect(getRecipe("toString")).toBeNull();
  });

  it("watches quietly when everything is normal", () => {
    const d = decide(input(), params);
    expect(d.verb).toBe("watch");
    expect(d.actions).toEqual([]);
    expect(d.alerts).toEqual([]);
  });

  it("pauses every active vault when the oracles differ by more than 5 %", () => {
    const d = decide(
      input({ supra: { price: price("0.05036552") * 108n / 100n, updatedAt: NOW }, watched: [watched(1), watched(2), watched(3, { paused: true }), watched(4, { killed: true })] }),
      params,
    );
    expect(d.verb).toBe("pause");
    expect(d.actions.map((a) => a.fn)).toEqual(["pause", "pause"]);
    expect(d.actions.map((a) => (a.fn === "pause" ? a.vault : null))).toEqual([vault(0x1001), vault(0x1002)]);
    expect(d.alerts.every((a) => a.cause === "oracle-gap")).toBe(true);
  });

  it("pauses when a price is frozen for more than 3 h", () => {
    const d = decide(input({ chainlink: { price: price("0.0504"), updatedAt: NOW - 4 * 3600 } }), params);
    expect(d.actions).toHaveLength(2);
    expect(d.alerts[0]!.cause).toBe("stale-price");
    expect(d.reason).toMatch(/Chainlink price is 4\.0 h old/);
  });

  it("pauses only the agent that spends too fast", () => {
    const d = decide(input({ watched: [watched(1, { spent: usdc("1.6"), previous: { spent: usdc("0.4"), at: NOW - 600 } }), watched(2)] }), params);
    expect(d.actions).toHaveLength(1);
    expect(d.actions[0]).toMatchObject({ fn: "pause", vault: vault(0x1001), cause: "fast-spend", target: "0.0.7019511" });
    expect(d.reason).toMatch(/dca-1 spent 60\.0% of its daily cap in 10 min/);
  });

  it("does not count spending spread over more than the fast-spend window", () => {
    const d = decide(input({ watched: [watched(1, { spent: usdc("1.6"), previous: { spent: usdc("0.4"), at: NOW - 2 * 3600 } })] }), params);
    expect(d.actions).toEqual([]);
  });

  it("pauses an agent with less than 5 HBAR", () => {
    const d = decide(input({ watched: [watched(1, { hbarTinybars: 3n * HBAR }), watched(2)] }), params);
    expect(d.actions).toHaveLength(1);
    expect(d.alerts[0]).toMatchObject({ cause: "low-hbar", target: "0.0.7019511" });
  });

  it("marks a TEST reading, and its pause is a real pause action", () => {
    const d = decide(input({ test: true, supra: { price: price("0.0600"), updatedAt: NOW } }), params);
    expect(d.reason.startsWith("TEST reading.")).toBe(true);
    expect(d.alerts.every((a) => a.test)).toBe(true);
    expect(d.data.test).toBe(true);
    expect(d.actions.every((a) => a.fn === "pause")).toBe(true);
  });

  it("does not pause on an oracle it could not read", () => {
    const d = decide(input({ chainlink: null }), params);
    expect(d.actions).toEqual([]);
    expect(d.reason).toMatch(/could not be read/);
  });

  it("only ever decides pauses, whatever it reads", () => {
    const supras = ["0.03", "0.0504", "0.07"];
    const ages = [0, 4 * 3600];
    for (const s of supras) {
      for (const age of ages) {
        for (const hbar of [0n, 10n * HBAR]) {
          const d = decide(input({ supra: { price: price(s), updatedAt: NOW - age }, watched: [watched(1, { hbarTinybars: hbar, spent: usdc("2"), previous: { spent: 0n, at: NOW - 60 } })] }), params);
          expect(d.actions.every((a) => a.fn === "pause")).toBe(true);
          expect(detectUnsafeText(d.reason), d.reason).toEqual([]);
          expect(
            DecisionMessageSchema.safeParse({ v: 1, type: "decision", turn: 1, decision: d.verb, amount: null, tokenId: null, venue: null, reason: d.reason, aiModel: null, aiReceiptHash: null, data: d.data }).success,
          ).toBe(true);
          for (const alert of d.alerts) {
            expect(AlertMessageSchema.safeParse({ v: 1, type: "alert", cause: alert.cause, target: alert.target, reason: alert.reason, test: alert.test }).success).toBe(true);
          }
        }
      }
    }
  });
});
