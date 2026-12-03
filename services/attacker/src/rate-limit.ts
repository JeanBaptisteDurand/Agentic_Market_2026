/**
 * A fixed-window counter per key (a client address, or "global").
 * Keys live in memory for the current window only: they are never logged or served.
 */
export class FixedWindowLimiter {
  readonly max: number;
  readonly windowMs: number;
  readonly maxKeys: number;
  #now: () => number;
  #windowStart: number;
  #counts = new Map<string, number>();

  constructor(options: { max: number; windowMs: number; maxKeys?: number; now?: () => number }) {
    if (!Number.isSafeInteger(options.max) || options.max < 1) {
      throw new RangeError("max must be a positive integer");
    }
    if (!Number.isSafeInteger(options.windowMs) || options.windowMs < 1) {
      throw new RangeError("windowMs must be a positive integer");
    }
    this.max = options.max;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 10_000;
    this.#now = options.now ?? Date.now;
    this.#windowStart = this.#now();
  }

  /** Counts one hit for `key`; returns false when the key is over its limit for this window. */
  hit(key: string): boolean {
    const now = this.#now();
    if (now - this.#windowStart >= this.windowMs) {
      this.#windowStart = now;
      this.#counts.clear();
    }
    const previous = this.#counts.get(key);
    // A full table refuses new keys until the window ends (bounded memory, fails closed).
    if (previous === undefined && this.#counts.size >= this.maxKeys) return false;
    const count = (previous ?? 0) + 1;
    this.#counts.set(key, count);
    return count <= this.max;
  }

  /** Whole seconds until the current window ends (at least 1). */
  retryAfterSeconds(): number {
    const left = this.windowMs - (this.#now() - this.#windowStart);
    return Math.max(1, Math.ceil(left / 1000));
  }
}
