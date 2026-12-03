/**
 * The Sentinel (spec S6 § 2 bis, P1): "Watch my agents: if prices look wrong or one of them
 * spends too fast, pause it and tell me."
 *
 * Every turn (1 to 5 minutes) it reads Chainlink and Supra (price and age), each watched vault
 * (the day's spend and its speed, paused or killed) and each watched agent's HBAR. If the oracles
 * differ by more than 5 %, if a price is older than 3 h (test S9), if an agent spends more than
 * half its daily cap within an hour, or if it has less than 5 HBAR: `pause()` on the vault
 * concerned, as its `guardian`.
 *
 * It can ONLY pause (I17): its only vault function is `pause`. It never resumes, stops, spends or
 * changes rules; it has no budget, no allowance and buys no AI. Only the owner resumes.
 * `fleet_test_sentinel` gives it a fake reading marked TEST; the pause that follows is real.
 */
import { z } from "zod";
import { formatHbar, LOW_HBAR_TINYBARS } from "@am/sdk";
import type { Address } from "../src/chain/evm.ts";
import { formatPrice, gapBps, type OraclePrice } from "../src/chain/oracles.ts";
import { percent, type Decision, type JournalData, type PauseAction, type RecipeInfo, type SentinelCause } from "./types.ts";

export const SENTINEL_ID = "sentinel";

export const SentinelParamsSchema = z.strictObject({
  /** Oracles further apart than this: pause everything (test S9: 5 %, Supra may drift up to 5 % between pushes). */
  maxOracleGapBps: z.number().int().min(10).max(5000).default(500),
  /** A price older than this is frozen: pause everything (test S9: 3 h). */
  maxPriceAgeSeconds: z.number().int().min(60).max(86_400).default(3 * 3600),
  /** Spending more than this share of the daily cap within `fastSpendWindowSeconds` is too fast. */
  fastSpendBps: z.number().int().min(100).max(10_000).default(5000),
  fastSpendWindowSeconds: z.number().int().min(60).max(86_400).default(3600),
  /** An agent under this many tinybars of HBAR is paused (spec S6 § 1: 5 HBAR). */
  lowHbarTinybars: z.number().int().min(0).max(1e15).default(Number(LOW_HBAR_TINYBARS)),
});
export type SentinelParams = z.output<typeof SentinelParamsSchema>;

export const SENTINEL: RecipeInfo<SentinelParams> = {
  id: SENTINEL_ID,
  name: "Sentinel",
  usesAi: false,
  allowedVaultFunctions: ["pause"],
  paramsSchema: SentinelParamsSchema,
  defaultTurnSeconds: 120,
};

export type WatchedVault = {
  /** The watched agent's short name (`dca-1`). */
  name: string;
  /** Its Hedera account; null if unknown. */
  account: string | null;
  vault: Address;
  paused: boolean;
  killed: boolean;
  /** The trading token's daily cap and what was spent in the rolling window, base units. */
  dailyCap: bigint;
  spent: bigint;
  /** The spend seen at an earlier look, and when; null at the first look. */
  previous: { spent: bigint; at: number } | null;
  /** The agent's HBAR in tinybars; null if unknown. */
  hbarTinybars: bigint | null;
};

export type SentinelInput = {
  now: number;
  chainlink: OraclePrice | null;
  supra: OraclePrice | null;
  /** The readings come from a `test-sentinel` order (marked TEST). */
  test: boolean;
  watched: readonly WatchedVault[];
};

export type SentinelAlert = { cause: SentinelCause; target: string | null; reason: string; test: boolean };

export type SentinelDecision = Decision & { alerts: SentinelAlert[] };

const hours = (seconds: number): string => `${(seconds / 3600).toFixed(1)} h`;

/** Pure: which vaults to pause, and why. Only `pause` actions, on vaults that are still active. */
export function decide(input: SentinelInput, params: SentinelParams): SentinelDecision {
  const data: JournalData = { watching: String(input.watched.length) };
  if (input.test) data.test = true;
  const active = input.watched.filter((w) => !w.paused && !w.killed);
  const pauses = new Map<Address, PauseAction>();
  const alerts: SentinelAlert[] = [];
  const pause = (w: WatchedVault, cause: SentinelCause, reason: string) => {
    if (!pauses.has(w.vault)) pauses.set(w.vault, { fn: "pause", vault: w.vault, target: w.account, cause });
    alerts.push({ cause, target: w.account, reason, test: input.test });
  };

  // The oracles: a problem with the market price pauses every active agent.
  let marketProblem: { cause: SentinelCause; reason: string } | null = null;
  if (input.chainlink !== null && input.supra !== null) {
    data.chainlinkPrice = formatPrice(input.chainlink.price);
    data.supraPrice = formatPrice(input.supra.price);
    const gap = gapBps(input.supra.price, input.chainlink.price);
    data.oracleGapBps = String(gap);
    const ageC = input.now - input.chainlink.updatedAt;
    const ageS = input.now - input.supra.updatedAt;
    if (gap > params.maxOracleGapBps) {
      marketProblem = { cause: "oracle-gap", reason: `The two oracles differ by ${percent(gap)} (limit ${percent(params.maxOracleGapBps)}).` };
    } else if (ageC > params.maxPriceAgeSeconds || ageS > params.maxPriceAgeSeconds) {
      const [which, age] = ageC >= ageS ? ["Chainlink", ageC] : ["Supra", ageS];
      marketProblem = { cause: "stale-price", reason: `The ${which} price is ${hours(age)} old (limit ${hours(params.maxPriceAgeSeconds)}).` };
    }
  } else {
    data.oracleRead = false;
  }
  if (marketProblem !== null) for (const w of active) pause(w, marketProblem.cause, marketProblem.reason);

  // Each agent: spending too fast, or too little HBAR left for its fees.
  for (const w of active) {
    if (w.previous !== null && w.dailyCap > 0n) {
      const elapsed = input.now - w.previous.at;
      const delta = w.spent - w.previous.spent;
      if (elapsed >= 0 && elapsed <= params.fastSpendWindowSeconds && delta * 10_000n > BigInt(params.fastSpendBps) * w.dailyCap) {
        const share = Number((delta * 10_000n) / w.dailyCap);
        pause(w, "fast-spend", `${w.name} spent ${percent(share)} of its daily cap in ${Math.max(1, Math.round(elapsed / 60))} min.`);
      }
    }
    if (w.hbarTinybars !== null && w.hbarTinybars < BigInt(params.lowHbarTinybars)) {
      pause(w, "low-hbar", `${w.name} has ${formatHbar(w.hbarTinybars, { minFractionDigits: 2 })} HBAR left for its fees.`);
    }
  }

  const actions = [...pauses.values()];
  const verb = actions.length > 0 ? "pause" : "watch";
  let reason: string;
  if (actions.length > 0) {
    const first = alerts[0]!.reason;
    reason = `${input.test ? "TEST reading. " : ""}${first} Pausing ${actions.length} vault${actions.length === 1 ? "" : "s"}.`;
  } else if (input.chainlink === null || input.supra === null) {
    reason = "An oracle could not be read; nothing paused on a failed read.";
  } else {
    reason = `${input.test ? "TEST reading. " : ""}${active.length} watched vault${active.length === 1 ? "" : "s"} look normal.`;
  }
  return { verb, reason, data, actions, amount: null, tokenId: null, venue: null, alerts };
}
