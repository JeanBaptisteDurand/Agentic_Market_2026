/**
 * The gateway's daily provider budget (docs/contracts/enclave-api.md, "Provider budget"): a safety
 * net next to the spend limit set in RedPill's own dashboard (a team task). Past it, the gateway
 * answers `503` with the reason **before forwarding anything** and before taking any payment.
 *
 * - The budget is in the provider's currency (micro-dollars), per UTC day (`PROVIDER_DAILY_BUDGET_USD`).
 * - Before a call is forwarded, its cost is **estimated from the request size** as an upper bound:
 *   1 input token per sealed byte (a byte-level tokenizer never makes more; dense text such as
 *   digits comes close), at most one context window of 1 M tokens, and the 8 192 output tokens the
 *   gateway allows; the estimate is **held**: the check and the hold are one synchronous step, so
 *   concurrent calls cannot all pass a budget that has room for one of them only.
 * - When the provider answers, the hold becomes the real cost (its token counts, or the estimate
 *   when they cannot be read). A call that may have been billed without an answer (a timeout after
 *   the request was sent, an unreadable `200`, a `5xx`) counts its estimate; only a call that never
 *   left, or a refusal the provider does not bill, gives its hold back.
 * - When only calls in flight fill the day (their holds, not the real cost), a new call gets a
 *   "try again shortly" answer with `Retry-After`: room comes back as soon as they settle.
 */
import { AI_SIZE_UNIT_BYTES } from "@am/sdk";
import type { GatewayModel } from "./models.ts";
import { MAX_OUTPUT_TOKENS } from "./upstream.ts";

/** Default daily budget: 20 $ of provider cost (≈ 2 000 usual Flash calls, ≈ 500 GLM-5.3 ones, COMPUTED from spec S2 § 2). */
export const DEFAULT_PROVIDER_DAILY_BUDGET_MICRO_USD = 20_000_000n;

/**
 * Bytes per input token in the estimate: 1, an upper bound (byte-level BPE makes at most one token
 * per byte; tokenizers that split digits one by one come close: 1 MB of digits ≈ 1 M tokens,
 * ESTIMATED). Ordinary code is 3.5 to 4 bytes per token: the hold is then about 4 times the real cost.
 */
export const ESTIMATE_BYTES_PER_TOKEN = 1;

/** No call sends more input than one context window: 1 M tokens (GLM-5.3, VERIFIED in spec S2; the largest of the models we sell, ESTIMATED for Flash). */
export const ESTIMATE_MAX_INPUT_TOKENS = 1_048_576;

/** The provider cost of a call of `sealedBytes`, estimated before it is forwarded (micro-dollars, high side). */
export function estimateCallMicroUsd(model: GatewayModel, sealedBytes: number): bigint {
  const bytes = Number.isSafeInteger(sealedBytes) && sealedBytes > 0 ? sealedBytes : AI_SIZE_UNIT_BYTES;
  const input = BigInt(Math.min(Math.ceil(bytes / ESTIMATE_BYTES_PER_TOKEN), ESTIMATE_MAX_INPUT_TOKENS));
  const output = BigInt(MAX_OUTPUT_TOKENS);
  // rounded up: an estimate never under-counts
  return (input * model.upstreamCost.input + output * model.upstreamCost.output + 999_999n) / 1_000_000n;
}

/** A held part of the day's budget, for one call being served. */
export type BudgetHold = {
  /** The provider answered: the hold becomes its real cost (micro-dollars). */
  settle(actualMicroUsd: bigint): void;
  /** The request never reached the provider, or the provider refused it without billing: the hold is given back. */
  release(): void;
  /** The estimate this hold took (micro-dollars). */
  readonly estimateMicroUsd: bigint;
};

/** Why a hold was refused: the day is spent (until 00:00 UTC), or the calls in flight hold the rest for now. */
export type BudgetRefusal = { ok: false; reason: string; retryAfterSeconds: number | null };

/** Seconds a caller is told to wait when only the calls in flight fill the day (they settle within the request limit, 90 s). */
export const BUDGET_BUSY_RETRY_SECONDS = 10;

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const usd = (micro: bigint): string => {
  const cents = (micro + 5_000n) / 10_000n;
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
};

export class ProviderBudget {
  readonly dailyMicroUsd: bigint;
  readonly #now: () => number;
  #day: string;
  /** Real cost of today's answered calls. */
  #spent = 0n;
  /** Estimates of the calls being served now (any day). */
  #held = 0n;

  constructor(options: { dailyMicroUsd?: bigint; now?: () => number } = {}) {
    const daily = options.dailyMicroUsd ?? DEFAULT_PROVIDER_DAILY_BUDGET_MICRO_USD;
    if (daily <= 0n) throw new Error("the provider budget must be above zero");
    this.dailyMicroUsd = daily;
    this.#now = options.now ?? Date.now;
    this.#day = utcDay(this.#now());
  }

  #roll(): void {
    const today = utcDay(this.#now());
    if (today !== this.#day) {
      this.#day = today;
      this.#spent = 0n;
    }
  }

  /** Today's real cost and what is held now (micro-dollars), for `/health` and the tests. */
  state(): { day: string; spentMicroUsd: bigint; heldMicroUsd: bigint; dailyMicroUsd: bigint } {
    this.#roll();
    return { day: this.#day, spentMicroUsd: this.#spent, heldMicroUsd: this.#held, dailyMicroUsd: this.dailyMicroUsd };
  }

  #spentReason(): string {
    return `this gateway's daily model budget (${usd(this.dailyMicroUsd)} $ of provider cost) is spent: no request is forwarded until 00:00 UTC; nothing was charged`;
  }

  /**
   * Null while today's real cost is under the budget; otherwise the reason (no payment is taken,
   * nothing is forwarded until 00:00 UTC). Holds of calls in flight do not count here: they may
   * settle lower within seconds (`hold` answers those with "try again shortly").
   */
  exhausted(): string | null {
    this.#roll();
    return this.#spent >= this.dailyMicroUsd ? this.#spentReason() : null;
  }

  /**
   * Holds `estimateMicroUsd` of today's budget, or refuses with the reason. Synchronous: two calls
   * at the same time cannot both take the last room.
   */
  hold(estimateMicroUsd: bigint): { ok: true; hold: BudgetHold } | BudgetRefusal {
    this.#roll();
    const estimate = estimateMicroUsd > 0n ? estimateMicroUsd : 1n;
    if (this.#spent >= this.dailyMicroUsd) return { ok: false, reason: this.#spentReason(), retryAfterSeconds: null };
    if (this.#spent + estimate > this.dailyMicroUsd) {
      // even alone, this call does not fit what is left of the day
      return { ok: false, reason: `this request (up to ${usd(estimate)} $ of provider cost, estimated from its size) would pass this gateway's daily model budget (${usd(this.dailyMicroUsd)} $); try a shorter request, or after 00:00 UTC; nothing was charged`, retryAfterSeconds: null };
    }
    if (this.#spent + this.#held + estimate > this.dailyMicroUsd) {
      // it fits once the calls in flight settle to their real cost
      return { ok: false, reason: `the calls being served now hold the rest of this gateway's daily model budget (${usd(this.dailyMicroUsd)} $); try again shortly; nothing was charged`, retryAfterSeconds: BUDGET_BUSY_RETRY_SECONDS };
    }
    this.#held += estimate;
    let done = false;
    const finish = (actual: bigint | null) => {
      if (done) return;
      done = true;
      this.#held -= estimate;
      this.#roll();
      if (actual !== null && actual > 0n) this.#spent += actual;
    };
    return { ok: true, hold: { settle: (actual) => finish(actual), release: () => finish(null), estimateMicroUsd: estimate } };
  }
}
