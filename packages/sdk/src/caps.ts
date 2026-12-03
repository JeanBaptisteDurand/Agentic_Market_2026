/**
 * The caps of the `init` wallet (invariant I11): 0.20 USDC per call (buying a credit pack
 * counts as one call) and 1 USDC per UTC day. The bridge and `skill_run` check them before
 * signing; above a cap, nothing is signed. There is no confirmation dialog for these
 * payments (I15 is for the fleet only).
 *
 * `decideSpend` is the pure rule; `createSpendGuard` adds a day counter and serializes
 * reservations so that two payments at the same time cannot both pass a cap.
 */
import { formatUsdc } from "./amounts.ts";
import { INIT_WALLET_CAPS } from "./constants.ts";

/** Caps in Circle USDC base units. To use GLM-5.3 (0.50 per pack), the person raises `perCall` explicitly. */
export type SpendCaps = { perCall: bigint; daily: bigint };

export type SpendRefusal = "invalid-amount" | "over-per-call-cap" | "over-daily-cap";

export type SpendDecision =
  | { allowed: true; spentAfter: bigint }
  | { allowed: false; reason: SpendRefusal; message: string };

/** The rule: a positive amount, at most the per-call cap, and today's total at most the daily cap. */
export function decideSpend(amount: bigint, spentToday: bigint, caps: SpendCaps = INIT_WALLET_CAPS): SpendDecision {
  if (amount <= 0n) return { allowed: false, reason: "invalid-amount", message: "the amount must be above zero" };
  if (amount > caps.perCall) {
    return {
      allowed: false,
      reason: "over-per-call-cap",
      message: `${formatUsdc(amount)} USDC is above the per-call cap of ${formatUsdc(caps.perCall)} USDC`,
    };
  }
  const spentAfter = spentToday + amount;
  if (spentAfter > caps.daily) {
    return {
      allowed: false,
      reason: "over-daily-cap",
      message: `${formatUsdc(amount)} USDC would bring today's spending to ${formatUsdc(spentAfter)} USDC, above the daily cap of ${formatUsdc(caps.daily)} USDC`,
    };
  }
  return { allowed: true, spentAfter };
}

/** The UTC day of a time, `YYYY-MM-DD`: the daily cap resets at 00:00 UTC. */
export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Where the spending of each day is kept (a file in `~/.config/<name>/`, memory in tests). */
export interface DayCounter {
  get(day: string): Promise<bigint>;
  /** Adds (or, with a negative amount, gives back) to the day's total; the total never goes below 0. */
  add(day: string, amount: bigint): Promise<void>;
}

export function createMemoryDayCounter(initial: Record<string, bigint> = {}): DayCounter {
  const totals = new Map<string, bigint>(Object.entries(initial));
  return {
    async get(day) {
      return totals.get(day) ?? 0n;
    },
    async add(day, amount) {
      const next = (totals.get(day) ?? 0n) + amount;
      totals.set(day, next < 0n ? 0n : next);
    },
  };
}

export type SpendGuard = {
  /** Checks the caps and, if allowed, counts the amount for today, before anything is signed. */
  reserve(amount: bigint): Promise<SpendDecision & { day: string }>;
  /** Gives back a reservation whose payment was not made. */
  release(day: string, amount: bigint): Promise<void>;
  spentToday(): Promise<bigint>;
};

export function createSpendGuard(options: { counter: DayCounter; caps?: SpendCaps; now?: () => number }): SpendGuard {
  const caps = options.caps ?? INIT_WALLET_CAPS;
  const now = options.now ?? (() => Date.now());
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    reserve(amount) {
      return serialized(async () => {
        const day = utcDay(now());
        const decision = decideSpend(amount, await options.counter.get(day), caps);
        if (decision.allowed) await options.counter.add(day, amount);
        return { ...decision, day };
      });
    },
    release(day, amount) {
      return serialized(() => options.counter.add(day, -amount));
    },
    spentToday() {
      return serialized(() => options.counter.get(utcDay(now())));
    },
  };
}
