/**
 * Chainlink round history, for Smart DCA+'s "cheap" (the price against its 7-day average) and
 * its 24 h volatility (spec S6 § 2).
 *
 * Reading every round of 7 days would take hundreds of `eth_call` per turn. We sample instead:
 * the rounds whose aggregator round number is a multiple of a stride, chosen so that samples are
 * about `targetSpacingSeconds` apart. The sampled ids stay the same from one turn to the next, so
 * a refresh only reads the few new ones (cached by round id). Chainlink round ids are
 * `phaseId << 64 | aggregatorRound`; the walk stops at the start of the current phase.
 */
import { readChainlinkLatest, readChainlinkRound, type ChainlinkRound } from "./oracles.ts";
import type { Address, EthCall } from "./evm.ts";

export type PriceSample = { price: bigint; at: number };

const ROUND_MASK = (1n << 64n) - 1n;
/** The rounds the time between two rounds is averaged over, once per host process. */
export const STRIDE_SPAN = 64n;

export type ChainlinkHistoryOptions = {
  ethCall: EthCall;
  aggregator: Address;
  decimals?: number;
  /** How far back to keep samples; default 7 days. */
  windowSeconds?: number;
  /** About how far apart samples should be; default 2 hours. */
  targetSpacingSeconds?: number;
  /** At most this many `getRoundData` reads per refresh; default 48. */
  maxReadsPerRefresh?: number;
};

export type HistoryRefresh = {
  latest: ChainlinkRound;
  /** Samples within the window, oldest first (the latest round included). */
  samples: PriceSample[];
  /** `getRoundData` calls made by this refresh. */
  reads: number;
};

export function createChainlinkHistory(options: ChainlinkHistoryOptions) {
  const windowSeconds = options.windowSeconds ?? 7 * 86_400;
  const spacing = options.targetSpacingSeconds ?? 2 * 3600;
  const maxReads = options.maxReadsPerRefresh ?? 48;
  const cache = new Map<bigint, ChainlinkRound>();
  let stride: bigint | null = null;

  /**
   * A round from the cache, or read once. A failed read is never remembered: a relay's error (a rate
   * limit, a timeout) and a round that does not exist read the same, and remembering it as missing cut
   * the history at that round for the host's whole life (measured 5/12 on testnet: 38 h kept of the
   * feed's 6 days, so a "7-day" average over 38 h). The walk stops at it and the next refresh reads it
   * again: one read per refresh, and the history grows back once the relay answers.
   */
  async function round(id: bigint, budget: { reads: number }): Promise<ChainlinkRound | null | "budget"> {
    const cached = cache.get(id);
    if (cached) return cached;
    if (budget.reads >= maxReads) return "budget";
    budget.reads++;
    const r = await readChainlinkRound(options.ethCall, options.aggregator, id, options.decimals);
    if (r !== null) cache.set(id, r);
    return r;
  }

  /**
   * One refresh at a time: agents of one host share this history and turn side by side
   * (`TURN_LANES`); a refresh asked while one runs gets that one's result (its `now` at most a
   * turn's length older), instead of a second walk over the same uncached rounds: with a cold
   * cache, 8 agents at once made 8 × 48 relay reads (docs/load.md § 4).
   */
  let inflight: Promise<HistoryRefresh> | null = null;
  function refresh(now: number): Promise<HistoryRefresh> {
    inflight ??= walk(now).finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function walk(now: number): Promise<HistoryRefresh> {
    const latest = await readChainlinkLatest(options.ethCall, options.aggregator, options.decimals);
    cache.set(latest.roundId, latest);
    const budget = { reads: 0 };
    const phase = latest.roundId & ~ROUND_MASK;
    const aggregatorRound = latest.roundId & ROUND_MASK;

    if (stride === null) {
      // Estimate the time between rounds once, over the last STRIDE_SPAN rounds (at least 1 s a round). One
      // gap was not enough (launch check of 6/12, LAUNCH-1): the last two testnet rounds were 90 s apart, the
      // feed's average about 850 s, so the stride was 80 rounds and 7 days held 10 samples, under the 12
      // that Smart DCA+ needs, on every turn after a restart.
      const span = aggregatorRound > STRIDE_SPAN ? STRIDE_SPAN : aggregatorRound - 1n;
      const back = span >= 1n ? await round(latest.roundId - span, budget) : null;
      const secondsPerRound = back && back !== "budget" ? Math.max(1, Math.floor((latest.updatedAt - back.updatedAt) / Number(span))) : 600;
      stride = BigInt(Math.max(1, Math.floor(spacing / secondsPerRound)));
    }

    const from = now - windowSeconds;
    // Aligned ids: multiples of the stride below the latest round.
    let id = (aggregatorRound / stride) * stride;
    if (id === aggregatorRound) id -= stride;
    while (id >= 1n) {
      const r = await round(phase | id, budget);
      if (r === "budget" || r === null) break;
      if (r.updatedAt < from) break;
      id -= stride;
    }

    // Forget what fell out of the window.
    for (const [key, r] of cache) if (r.updatedAt < from - spacing) cache.delete(key);

    const samples = [...cache.values()]
      .filter((r) => r.updatedAt >= from && r.updatedAt <= now && (r.roundId & ~ROUND_MASK) === phase)
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .map((r) => ({ price: r.price, at: r.updatedAt }));
    return { latest, samples, reads: budget.reads };
  }

  return { refresh };
}

export type ChainlinkHistory = ReturnType<typeof createChainlinkHistory>;

/**
 * The time-weighted average price over [from, to]: each sample's price holds until the next
 * sample. Before the first sample nothing is known, so the average covers [first sample, to].
 * Returns null without samples, and the covered seconds otherwise.
 */
export function timeWeightedAverage(samples: readonly PriceSample[], from: number, to: number): { average: bigint; coveredSeconds: number } | null {
  const sorted = [...samples].filter((s) => s.at <= to).sort((a, b) => a.at - b.at);
  if (sorted.length === 0) return null;
  // The last sample at or before `from` starts the integral at `from`.
  let startIndex = 0;
  for (let i = 0; i < sorted.length; i++) if (sorted[i]!.at <= from) startIndex = i;
  const used = sorted.slice(startIndex);
  let weighted = 0n;
  let total = 0;
  for (let i = 0; i < used.length; i++) {
    const start = Math.max(used[i]!.at, from);
    const end = i + 1 < used.length ? Math.max(used[i + 1]!.at, from) : to;
    const seconds = Math.max(0, end - start);
    weighted += used[i]!.price * BigInt(seconds);
    total += seconds;
  }
  if (total === 0) return { average: used[used.length - 1]!.price, coveredSeconds: 0 };
  return { average: weighted / BigInt(total), coveredSeconds: total };
}

/** The 24 h price range over its mean, in basis points: (max − min) / mean. Null below 2 samples. */
export function rangeVolatilityBps(samples: readonly PriceSample[]): number | null {
  if (samples.length < 2) return null;
  let min = samples[0]!.price;
  let max = min;
  let sum = 0n;
  for (const s of samples) {
    if (s.price < min) min = s.price;
    if (s.price > max) max = s.price;
    sum += s.price;
  }
  const mean = sum / BigInt(samples.length);
  if (mean <= 0n) return null;
  return Number(((max - min) * 10_000n) / mean);
}
