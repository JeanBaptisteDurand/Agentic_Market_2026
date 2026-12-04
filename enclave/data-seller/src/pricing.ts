/**
 * The adaptive price (spec S6 § 2 ter, "il est adaptatif"; Hedera's "Adaptive agent" idea): the
 * data seller watches its own Circle USDC balance (what pays its AI) and
 *
 * - under the **floor** (one AI summary by default), raises its price by a fixed **step**, once per
 *   check, up to the **cap**;
 * - at or above the floor, comes back down by one step per check, to its **base** price (0.02 USDC);
 * - when `stopBelow` is set: at the cap and still under `stopBelow`, **stops selling** cleanly (a
 *   503 that says why) until its balance is back at the floor (an operator's top-up).
 *
 * It is armed by the first sale: a machine is born with no USDC, which says nothing about its
 * business yet. The price is the machine's alone: a caller can never lower it (the 402 names it,
 * and a payment for another amount does not match). Every change is logged, listed in
 * `GET /v1/snapshot/status`, and given to the `onChange` listeners: the seller writes it on
 * `ledger-<agent>` as a `service-change` line (`priceChangeLine`: the new price, the old one, the
 * reason; no money moves). The amounts actually paid are the revenue lines (one per sale, at the
 * price of that sale).
 */
import { formatUsdc, serviceChangeLine, type LedgerLine, type ServiceChangeEvent } from "@am/sdk";
import type { Logger } from "@am/enclave-kit";

export type PricePolicy = {
  /** The price of one snapshot (Circle USDC base units): 0.02 USDC. */
  base: bigint;
  /** One step up or down: 0.005 USDC. */
  step: bigint;
  /** The highest price: 0.05 USDC. */
  cap: bigint;
  /** Under this balance the price goes up: one AI summary, 0.015 USDC. */
  floor: bigint;
  /** At the cap and under this balance, the machine stops selling; null: it never stops. */
  stopBelow: bigint | null;
};

export const DEFAULT_PRICE_POLICY: PricePolicy = { base: 20_000n, step: 5_000n, cap: 50_000n, floor: 15_000n, stopBelow: null };

export type PriceEvent = { at: string; event: "raised" | "lowered" | "stopped" | "resumed"; price: string; balance: string };

/** A change, for the listeners: prices and balance in base units, `at` in unix milliseconds. */
export type PriceChange = { event: PriceEvent["event"]; price: bigint; previousPrice: bigint; balance: bigint; at: number };

const LINE_EVENT: Record<PriceChange["event"], ServiceChangeEvent> = { raised: "price-raised", lowered: "price-lowered", stopped: "stopped", resumed: "resumed" };
/** The reason codes of the data seller's `service-change` lines (docs/contracts/hcs-messages.md). */
export const PRICE_CHANGE_REASONS: Record<PriceChange["event"], string> = {
  raised: "balance-under-floor",
  stopped: "balance-under-stop",
  lowered: "balance-at-floor",
  resumed: "balance-at-floor",
};

/** The `service-change` ledger line of a change of the paid route `service` (no money moves). */
export function priceChangeLine(change: PriceChange, service: string): LedgerLine {
  return serviceChangeLine({
    event: LINE_EVENT[change.event],
    service,
    amount: change.price,
    previousAmount: change.previousPrice,
    reason: PRICE_CHANGE_REASONS[change.event],
    at: Math.floor(change.at / 1000),
  });
}

export class PolicyError extends Error {
  override name = "PolicyError";
}

export function checkPolicy(policy: PricePolicy): PricePolicy {
  if (policy.base <= 0n || policy.step <= 0n || policy.cap < policy.base || policy.floor < 0n) throw new PolicyError("the price policy needs base > 0, step > 0, cap >= base, floor >= 0");
  if (policy.stopBelow !== null && (policy.stopBelow < 0n || policy.stopBelow > policy.floor)) throw new PolicyError("stopBelow must be between 0 and the floor");
  return policy;
}

export class AdaptivePrice {
  readonly policy: PricePolicy;
  readonly #balanceOf: () => Promise<bigint>;
  readonly #log: Logger;
  readonly #now: () => number;
  #price: bigint;
  #stopped: string | null = null;
  #balance: bigint | null = null;
  #balanceAt: number | null = null;
  #armed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  readonly #listeners: Array<(change: PriceChange) => void> = [];
  readonly events: PriceEvent[] = [];

  constructor(options: { policy?: PricePolicy; balanceOf: () => Promise<bigint>; log: Logger; now?: () => number }) {
    this.policy = checkPolicy(options.policy ?? DEFAULT_PRICE_POLICY);
    this.#balanceOf = options.balanceOf;
    this.#log = options.log;
    this.#now = options.now ?? Date.now;
    this.#price = this.policy.base;
  }

  /** The price of the next sale (base units). */
  get price(): bigint {
    return this.#price;
  }

  /** Why the machine does not sell now; null while it sells. */
  get stopped(): string | null {
    return this.#stopped;
  }

  /** The last balance read (base units); null before the first read or after a failed one. */
  get balance(): bigint | null {
    return this.#balance;
  }

  /** True when the last balance read can pay `amount` (unknown: true, the purchase's own checks still apply). */
  canPay(amount: bigint): boolean {
    return this.#balance === null || this.#balance >= amount;
  }

  /** A sale was made: the policy is armed from now on. */
  noteSale(): void {
    this.#armed = true;
  }

  get armed(): boolean {
    return this.#armed;
  }

  /** Calls `listener` on every change (the seller writes it on its ledger). A listener that throws changes nothing. */
  onChange(listener: (change: PriceChange) => void): void {
    this.#listeners.push(listener);
  }

  #record(event: PriceEvent["event"], balance: bigint, previousPrice: bigint): void {
    const at = this.#now();
    this.events.push({ at: new Date(at).toISOString(), event, price: formatUsdc(this.#price, { minFractionDigits: 2 }), balance: formatUsdc(balance, { minFractionDigits: 2 }) });
    if (this.events.length > 50) this.events.shift();
    this.#log.info(`price.${event}`, { price: formatUsdc(this.#price), balance: formatUsdc(balance) });
    for (const listener of this.#listeners) {
      try {
        listener({ event, price: this.#price, previousPrice, balance, at });
      } catch {
        this.#log.error("price.listener.failed", { event });
      }
    }
  }

  /** Reads the balance and applies the policy once. A failed read changes nothing. */
  async check(): Promise<void> {
    let balance: bigint;
    try {
      balance = await this.#balanceOf();
    } catch {
      this.#balance = null;
      this.#log.warn("price.balance.unknown");
      return;
    }
    this.#balance = balance;
    this.#balanceAt = this.#now();
    if (!this.#armed) return;
    const p = this.policy;
    const previous = this.#price;
    if (balance < p.floor) {
      if (this.#price < p.cap) {
        this.#price = this.#price + p.step > p.cap ? p.cap : this.#price + p.step;
        this.#record("raised", balance, previous);
      } else if (p.stopBelow !== null && balance < p.stopBelow && this.#stopped === null) {
        this.#stopped = `stopped selling: its USDC balance (${formatUsdc(balance)} USDC) is under ${formatUsdc(p.stopBelow)} USDC at its highest price (${formatUsdc(p.cap)} USDC); it sells again once its balance is back at ${formatUsdc(p.floor)} USDC`;
        this.#record("stopped", balance, previous);
      }
      return;
    }
    if (this.#stopped !== null) {
      this.#stopped = null;
      this.#record("resumed", balance, previous);
      return;
    }
    if (this.#price > p.base) {
      this.#price = this.#price - p.step < p.base ? p.base : this.#price - p.step;
      this.#record("lowered", balance, previous);
    }
  }

  /** Checks now, then every `periodMs`. */
  start(periodMs: number): void {
    if (this.#timer !== null) return;
    void this.check();
    this.#timer = setInterval(() => void this.check(), periodMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** For `GET /v1/snapshot/status`. */
  status() {
    return {
      price: formatUsdc(this.#price, { minFractionDigits: 2 }),
      basePrice: formatUsdc(this.policy.base, { minFractionDigits: 2 }),
      cap: formatUsdc(this.policy.cap, { minFractionDigits: 2 }),
      step: formatUsdc(this.policy.step, { minFractionDigits: 2 }),
      floor: formatUsdc(this.policy.floor, { minFractionDigits: 2 }),
      stopBelow: this.policy.stopBelow === null ? null : formatUsdc(this.policy.stopBelow, { minFractionDigits: 2 }),
      selling: this.#stopped === null,
      stoppedReason: this.#stopped,
      armed: this.#armed,
      balance: this.#balance === null ? null : formatUsdc(this.#balance, { minFractionDigits: 2 }),
      balanceReadAt: this.#balanceAt === null ? null : new Date(this.#balanceAt).toISOString(),
      events: [...this.events],
    };
  }
}
