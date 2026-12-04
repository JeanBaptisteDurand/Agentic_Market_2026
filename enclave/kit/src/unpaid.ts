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
