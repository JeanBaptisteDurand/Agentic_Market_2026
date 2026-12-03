/**
 * Declared off-chain costs (spec S2 § 1, "les coûts hors chaîne déclarés"): the VM at Phala (a
 * fixed price per day) and, for the gateway, the model at RedPill (what each request cost,
 * computed from the tokens the provider reports). They are written to `ledger-<agent>` once per
 * period as `offchain-cost` lines, in micro-dollars, marked as such.
 *
 * "Every on-chain gain and cost is on HCS; off-chain costs are declared there too."
 */
import type { Ledger } from "./ledger.ts";

export type FixedCost = { vendor: string; microUsdPerDay: bigint };

export class CostMeter {
  readonly #variable = new Map<string, bigint>();

  /** Adds a variable cost (micro-dollars) to the current period. */
  add(vendor: string, microUsd: bigint): void {
    if (microUsd <= 0n) return;
    this.#variable.set(vendor, (this.#variable.get(vendor) ?? 0n) + microUsd);
  }

  /** What is counted for a vendor in the current period. */
  pending(vendor: string): bigint {
    return this.#variable.get(vendor) ?? 0n;
  }

  /** Writes the period's lines: fixed costs prorated to the period, plus the variable costs counted. */
  flush(ledger: Ledger, fixed: readonly FixedCost[], period: { from: number; to: number }): void {
    const seconds = BigInt(Math.max(0, period.to - period.from));
    for (const cost of fixed) ledger.declareOffchainCost(cost.vendor, (cost.microUsdPerDay * seconds) / 86_400n, period);
    for (const [vendor, amount] of this.#variable) ledger.declareOffchainCost(vendor, amount, period);
    this.#variable.clear();
  }
}

/** Every `periodMs` (one day by default), writes the period's off-chain cost lines. */
export function scheduleCostLines(options: {
  ledger: Ledger;
  meter: CostMeter;
  fixed: readonly FixedCost[];
  periodMs?: number;
  now?: () => number;
}): { stop(): void; flushNow(): void } {
  const now = options.now ?? Date.now;
  const periodMs = options.periodMs ?? 86_400_000;
  let from = Math.floor(now() / 1000);
  const flushNow = () => {
    const to = Math.floor(now() / 1000);
    if (to <= from) return;
    options.meter.flush(options.ledger, options.fixed, { from, to });
    from = to;
  };
  const timer = setInterval(flushNow, periodMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), flushNow };
}
