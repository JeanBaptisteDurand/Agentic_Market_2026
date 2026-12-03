/**
 * The machine's ledger `ledger-<agent>` on HCS (ARCHITECTURE § 5.5, spec S2 § 1,
 * docs/contracts/hcs-messages.md): one `ledger-line` message per revenue and per cost, written
 * by the machine key (the topic's submit key). Each receipt is one line, by its hash (I9).
 *
 * Kinds of lines a machine writes:
 * - `revenue`: one per receipt (`ledgerLineFromReceipt`); for a call served from a credit pack,
 *   `txId` is the transaction that bought the pack;
 * - `usdc-cost`: USDC the machine paid on Hedera (a skill's AI plan, a split);
 * - `hbar-fee`: the operator's 25 HBAR, written once when the account is born (they pay every
 *   later HCS fee, so fees are not written again one by one);
 * - `offchain-cost`: declared costs paid outside Hedera (the VM at Phala, the model at RedPill),
 *   marked as such, with their amount and period.
 *
 * Writing is a queue: lines wait until the topic exists, keep their order, and are retried.
 * Messages hold hashes and amounts only, never content.
 */
import { encodeHcsMessage, hbarFeeLine, LedgerLineMessageSchema, offchainCostLine, type LedgerLine } from "@am/sdk";
import type { HederaOps } from "./hedera.ts";
import type { Logger } from "./log.ts";
import { silentLogger } from "./log.ts";

export type LedgerTarget = { accountId: string; topicId: string };

export type LedgerOptions = {
  hedera: HederaOps;
  /** The account and the topic, once the machine has created it; null before. */
  target: () => LedgerTarget | null;
  log?: Logger;
  /** Delay between retries of a failed submission (ms). */
  retryMs?: number;
};

export class Ledger {
  readonly #hedera: HederaOps;
  readonly #target: () => LedgerTarget | null;
  readonly #log: Logger;
  readonly #retryMs: number;
  readonly #queue: Uint8Array[] = [];
  #running: Promise<void> | null = null;
  #written = 0;
  #idle: Array<() => void> = [];

  constructor(options: LedgerOptions) {
    this.#hedera = options.hedera;
    this.#target = options.target;
    this.#log = options.log ?? silentLogger;
    this.#retryMs = options.retryMs ?? 5_000;
  }

  /** Lines written to HCS so far. */
  get written(): number {
    return this.#written;
  }

  /** Lines waiting to be written. */
  get pending(): number {
    return this.#queue.length;
  }

  /** Validates a line (one HCS chunk at most) and queues it. */
  append(line: LedgerLine): void {
    const bytes = encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line }, { singleChunk: true });
    this.#queue.push(bytes);
    this.kick();
  }

  /** A declared off-chain cost (micro-dollars) over a period. */
  declareOffchainCost(vendor: string, amountMicroUsd: bigint, period: { from: number; to: number }): void {
    if (amountMicroUsd <= 0n) return;
    this.append(offchainCostLine({ amountMicroUsd, vendor, at: period.to, period }));
  }

  /** The HBAR the operator gave the machine at birth, written once as its HBAR cost. */
  recordFunding(funding: { txId: string; tinybars: bigint; at: number }): void {
    this.append(hbarFeeLine({ tinybars: funding.tinybars, at: funding.at, txId: funding.txId }));
  }

  /** Starts writing what is queued, if the topic exists. */
  kick(): void {
    if (this.#running || this.#queue.length === 0) return;
    this.#running = this.#drain().finally(() => {
      this.#running = null;
      if (this.#queue.length > 0 && this.#target() !== null) setTimeout(() => this.kick(), this.#retryMs).unref?.();
      if (this.#queue.length === 0) for (const resolve of this.#idle.splice(0)) resolve();
    });
  }

  async #drain(): Promise<void> {
    while (this.#queue.length > 0) {
      const target = this.#target();
      if (target === null) return;
      const message = this.#queue[0]!;
      try {
        await this.#hedera.submitMessage(target.accountId, target.topicId, message);
        this.#queue.shift();
        this.#written++;
      } catch {
        this.#log.warn("ledger.submit.failed", { pending: this.#queue.length });
        return;
      }
    }
  }

  /** Resolves when every queued line is written (tests, shutdown). */
  async flush(): Promise<void> {
    this.kick();
    if (this.#queue.length === 0 && this.#running === null) return;
    await new Promise<void>((resolve) => this.#idle.push(resolve));
  }
}
