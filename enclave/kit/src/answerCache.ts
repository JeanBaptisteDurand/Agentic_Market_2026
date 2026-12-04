/**
 * Charged sealed answers kept a few minutes (red team goal 5, "an answer lost during its
 * settlement", docs/security-review.md): a client whose connection drops while the machine settles
 * its payment (the facilitator submits the transfer to Hedera: a few seconds) has paid without
 * the answer. When the **same sealed bytes** come back (the client retries once with the bytes it
 * already sent), the machine serves the answer it sealed then, with no new charge.
 *
 * - Keyed by the sha256 of the **whole** sealed message (`enc ‖ ciphertext`), and served only to
 *   exactly those bytes: the AEAD makes a valid message with that `enc` unforgeable by anyone but
 *   its sender, and the answer is sealed to the sender's ephemeral key, so nobody else can open it.
 * - Only answers that were charged (a receipt) are kept: an uncharged answer cost the caller
 *   nothing, and it seals a new request.
 * - Bounded: `ttlMs` (default 5 minutes), `maxBytes` in all (default 64 MiB, one video-cut answer
 *   fits); the oldest entries go first, an answer larger than the whole budget is not kept.
 * - Served again `maxReplays` times at most (default 2), then forgotten (the bytes are then refused
 *   as a replay): a client resends once (the bridge, skill_run), so one payment never buys an
 *   unbounded number of downloads of its answer, each a full copy held while it is sent (red team
 *   2, goal 2, R1).
 * - In memory: a restarted machine has new keys, and its old sealed messages cannot be opened.
 */
import { createHash } from "node:crypto";

/** How long a charged answer is kept (ms), by default. */
export const ANSWER_CACHE_TTL_MS = 5 * 60_000;
/** The sealed bytes kept at most, all answers together, by default. */
export const ANSWER_CACHE_MAX_BYTES = 64 * 1024 * 1024;
/**
 * How many times a kept answer is served again, by default: the client's one resend, and one more
 * if that download breaks too (red team 2, goal 2, R1).
 */
export const ANSWER_CACHE_MAX_REPLAYS = 2;

export type CachedAnswer = {
  /** The sealed answer, exactly as it was sent the first time. */
  sealed: Uint8Array;
  /** The outer headers of that answer (`payment-response` of the settlement, its content type). */
  headers: Record<string, string>;
};

type Entry = CachedAnswer & { at: number; replays: number };

/** The cache key of a sealed message: sha256 of all its bytes, in hex. */
export function sealedMessageKey(message: Uint8Array): string {
  return createHash("sha256").update(message).digest("hex");
}

export class AnswerCache {
  readonly #entries = new Map<string, Entry>();
  readonly #ttlMs: number;
  readonly #maxBytes: number;
  readonly #maxReplays: number;
  readonly #now: () => number;
  #bytes = 0;

  constructor(options: { ttlMs?: number; maxBytes?: number; maxReplays?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? ANSWER_CACHE_TTL_MS;
    this.#maxBytes = options.maxBytes ?? ANSWER_CACHE_MAX_BYTES;
    this.#maxReplays = options.maxReplays ?? ANSWER_CACHE_MAX_REPLAYS;
    if (!(Number.isSafeInteger(this.#ttlMs) && this.#ttlMs > 0)) throw new RangeError("answer cache ttlMs must be a positive integer");
    if (!(Number.isSafeInteger(this.#maxBytes) && this.#maxBytes >= 0)) throw new RangeError("answer cache maxBytes must be an integer of at least 0");
    if (!(Number.isSafeInteger(this.#maxReplays) && this.#maxReplays > 0)) throw new RangeError("answer cache maxReplays must be a positive integer");
    this.#now = options.now ?? Date.now;
  }

  /** Keeps the answer to `key`; false when it is larger than the whole budget (not kept). */
  put(key: string, answer: CachedAnswer): boolean {
    this.#prune();
    const size = answer.sealed.byteLength;
    if (size > this.#maxBytes) return false;
    this.#delete(key);
    // the oldest first, until it fits (a Map iterates in insertion order)
    for (const [oldKey] of this.#entries) {
      if (this.#bytes + size <= this.#maxBytes) break;
      this.#delete(oldKey);
    }
    this.#entries.set(key, { sealed: answer.sealed, headers: { ...answer.headers }, at: this.#now(), replays: 0 });
    this.#bytes += size;
    return true;
  }

  /**
   * The answer kept for exactly these sealed bytes' key, if it is still fresh, served once more: it
   * is forgotten once it has been served `maxReplays` times.
   */
  get(key: string): CachedAnswer | null {
    this.#prune();
    const entry = this.#entries.get(key);
    if (!entry) return null;
    entry.replays += 1;
    if (entry.replays >= this.#maxReplays) this.#delete(key);
    return { sealed: entry.sealed, headers: { ...entry.headers } };
  }

  /** Answers kept now. */
  get size(): number {
    this.#prune();
    return this.#entries.size;
  }

  /** Sealed bytes kept now. */
  get bytes(): number {
    this.#prune();
    return this.#bytes;
  }

  #delete(key: string): void {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.delete(key);
    this.#bytes -= entry.sealed.byteLength;
  }

  #prune(): void {
    const oldest = this.#now() - this.#ttlMs;
    for (const [key, entry] of this.#entries) {
      if (entry.at > oldest) break;
      this.#delete(key);
    }
  }
}
