/**
 * Work a payer left unpaid (red team goal 5, findings U1 to U3 of docs/security-review.md).
 *
 * A machine charges after the work (x402 is verified, the work done, then settled; a credit unit
 * is reserved, then taken), and charges nothing when the work cannot reach the caller: the caller
 * hung up before the answer, or its payment failed to settle (the payer moved its USDC away
 * between `/verify` and `/settle`). That is right for an honest payer, but the work was done: the
 * gateway paid its model provider for it. Without a bound, one payer can repeat it for free, call
 * after call, until the gateway's daily provider budget is spent for everyone.
 *
 * So a machine counts, per payer and per UTC day, the served calls left unpaid that way; past
 * `limit`, that payer's calls are refused before any work (inner `429`, nothing charged, nothing
 * forwarded) until 00:00 UTC. In memory: a restarted machine has new keys anyway.
 */

/** Served calls one payer may leave unpaid per UTC day before its calls are refused (default). */
export const DEFAULT_UNPAID_PER_PAYER_DAILY = 5;

/**
 * Paid calls of one payer per UTC day that answered an error after the machine's work was billed
 * (a provider time-out or 5xx), before its calls are refused (default). Higher than the hang-ups'
 * allowance: an honest payer meets a slow or failing provider now and then, and a skill machine
 * buys for every user of its skill.
 */
export const DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY = 10;

/**
 * How long a payer that reached its billed errors' allowance is refused before it may try one call
 * again (default 5 minutes): a provider outage then ends in a short pause, not a day's lock-out.
 */
export const DEFAULT_BILLED_ERROR_COOL_DOWN_MS = 5 * 60_000;

/** Verified x402 payments of one payer being served at once, before settlement (default). */
export const DEFAULT_X402_IN_FLIGHT_PER_PAYER = 1;

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Seconds until the next 00:00 UTC (at least 1). */
export function secondsUntilUtcMidnight(now: number): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - now) / 1000));
}

export class UnpaidWork {
  readonly limit: number;
  readonly #now: () => number;
  #day = "";
  readonly #count = new Map<string, number>();

  constructor(limit: number = DEFAULT_UNPAID_PER_PAYER_DAILY, now: () => number = Date.now) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("unpaidPerPayerDaily must be an integer of at least 1");
    this.limit = limit;
    this.#now = now;
  }

  #today(): void {
    const day = utcDay(this.#now());
    if (day !== this.#day) {
      this.#day = day;
      this.#count.clear();
    }
  }

  /** True while `payer` (an EVM address) may still be served today. */
  allowed(payer: string): boolean {
    return this.count(payer) < this.limit;
  }

  /** One served call of `payer` was not charged (it hung up, or its payment did not settle). */
  add(payer: string): void {
    this.#today();
    const key = payer.toLowerCase();
    this.#count.set(key, (this.#count.get(key) ?? 0) + 1);
  }

  count(payer: string): number {
    this.#today();
    return this.#count.get(payer.toLowerCase()) ?? 0;
  }

  /** Why `payer` is refused, for the answer. */
  message(): string {
    return `this payer left ${this.limit} served calls unpaid today (it hung up before the answer, or its payment did not settle after the work): no more calls until 00:00 UTC; nothing was charged`;
  }
}

/**
 * Paid calls of one payer that answered an error after the machine's work was billed (red team
 * goal 5, remains 2; review of 4/12, finding 6). A billed error adds one; a charged call of the
 * same payer takes one off (so errors are not free: each one past the allowance costs a paid call).
 * At `limit`, the payer is refused for `coolDownMs`, then may try one call again (its count goes
 * back to `limit - 1`): an honest payer whose provider failed for a while, our own machines
 * included, is served again a few minutes after the provider recovers, while a payer shaping its
 * requests to fail gets at most one free error per cool-down. Cleared at 00:00 UTC (bounded memory).
 */
export class BilledErrors {
  readonly limit: number;
  readonly coolDownMs: number;
  readonly #now: () => number;
  #day = "";
  readonly #count = new Map<string, number>();
  readonly #lockedUntil = new Map<string, number>();

  constructor(limit: number = DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY, coolDownMs: number = DEFAULT_BILLED_ERROR_COOL_DOWN_MS, now: () => number = Date.now) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("billedErrorsPerPayerDaily must be an integer of at least 1");
    if (!Number.isFinite(coolDownMs) || coolDownMs < 0) throw new RangeError("billedErrorCoolDownMs must be a number of at least 0");
    this.limit = limit;
    this.coolDownMs = coolDownMs;
    this.#now = now;
  }

  #today(): void {
    const day = utcDay(this.#now());
    if (day !== this.#day) {
      this.#day = day;
      this.#count.clear();
      this.#lockedUntil.clear();
    }
  }

  /** True while `payer` may be served; after a cool-down, one call is allowed again. */
  allowed(payer: string): boolean {
    this.#today();
    const key = payer.toLowerCase();
    const until = this.#lockedUntil.get(key);
    if (until === undefined) return true;
    if (this.#now() < until) return false;
    this.#lockedUntil.delete(key);
    this.#count.set(key, this.limit - 1);
    return true;
  }

  /** Seconds until `payer` may try again (at least 1). */
  retryAfterSeconds(payer: string): number {
    const until = this.#lockedUntil.get(payer.toLowerCase()) ?? this.#now();
    return Math.max(1, Math.ceil((until - this.#now()) / 1000));
  }

  /** One paid call of `payer` answered an error after billed work. */
  add(payer: string): void {
    this.#today();
    const key = payer.toLowerCase();
    const count = (this.#count.get(key) ?? 0) + 1;
    this.#count.set(key, count);
    if (count >= this.limit) this.#lockedUntil.set(key, this.#now() + this.coolDownMs);
  }

  /** One paid call of `payer` was charged: one billed error less. */
  charged(payer: string): void {
    this.#today();
    const key = payer.toLowerCase();
    const count = this.#count.get(key) ?? 0;
    if (count <= 1) this.#count.delete(key);
    else this.#count.set(key, count - 1);
  }

  count(payer: string): number {
    this.#today();
    return this.#count.get(payer.toLowerCase()) ?? 0;
  }
}
