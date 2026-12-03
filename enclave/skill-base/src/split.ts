/**
 * The split (spec S5 § 5): after each settled payment, the machine's own key makes ONE Hedera
 * transfer with several recipients (creator, operator, platform), atomic: either every part
 * moves, or none.
 *
 * - **Recipients come from the chain, never from the request**: the creator of the skill version
 *   in `SkillRegistry`, the operator the machine named on `EnclaveRegistry` (`operatorOf`), the
 *   platform (`SkillRegistry.owner()`); their accounts from the mirror node. No operator named:
 *   its part goes to the platform (both are the team's).
 * - **Parts from the chain too**: the basis points of the version in `SkillRegistry`.
 * - **Base** (spec S5 § 5, open question "le solde de la machine"): `net` by default, the price
 *   less what the call cost on chain (the AI plan), so the machine's USDC balance does not drop
 *   with each call; `gross` shares the whole price.
 * - Exact sums: creator and operator parts are rounded down, the platform takes the remainder;
 *   the parts always add up to the base.
 * - One `usdc-cost` line on `ledger-<agent>` per split (its transaction, the creator as the
 *   counterparty, the total paid out); the transaction on HashScan shows every recipient.
 * - A transfer whose outcome is unknown (the node did not answer) is looked up before it is ever
 *   sent again, so a part is never paid twice.
 */
import { formatUsdc, hashscanTransactionUrl, HEDERA_TESTNET_EXTERNAL, LedgerLineSchema, type LedgerLine } from "@am/sdk";
import type { Ledger, Logger } from "@am/enclave-kit";
import type { GateChainReads } from "./chain.ts";

export type SplitBps = { creator: number; operator: number; platform: number };
export type SplitLeg = { role: "creator" | "operator" | "platform"; account: string; amount: bigint };

export class SplitError extends Error {
  override name = "SplitError";
}

/** The base of the split: `net` = price less the call's on-chain costs (never below zero). */
export function splitBase(gross: bigint, costs: bigint, base: "net" | "gross"): bigint {
  if (base === "gross") return gross;
  return gross > costs ? gross - costs : 0n;
}

/** The three parts of `total`, exactly: creator and operator rounded down, the platform the rest. */
export function splitAmounts(total: bigint, bps: SplitBps): { creator: bigint; operator: bigint; platform: bigint } {
  if (bps.creator < 0 || bps.operator < 0 || bps.platform < 0 || bps.creator + bps.operator + bps.platform !== 10_000) {
    throw new SplitError("the split must add up to 10000 basis points");
  }
  if (total < 0n) throw new SplitError("negative amount");
  const creator = (total * BigInt(bps.creator)) / 10_000n;
  const operator = (total * BigInt(bps.operator)) / 10_000n;
  return { creator, operator, platform: total - creator - operator };
}

export type SplitRecipients = { creator: string; operator: string; platform: string };

/**
 * The legs of one transfer: parts to the same account are merged, zero parts dropped (Hedera
 * refuses a zero or repeated account in one token transfer list).
 */
export function splitLegs(total: bigint, bps: SplitBps, recipients: SplitRecipients): SplitLeg[] {
  const parts = splitAmounts(total, bps);
  const legs: SplitLeg[] = [];
  for (const role of ["creator", "operator", "platform"] as const) {
    const amount = parts[role];
    if (amount === 0n) continue;
    const same = legs.find((l) => l.account === recipients[role]);
    if (same) same.amount += amount;
    else legs.push({ role, account: recipients[role], amount });
  }
  return legs;
}

/** The recipients, read on chain (cached `ttlMs`). Throws `SplitError` when one cannot be resolved. */
export class RecipientBook {
  readonly #reads: GateChainReads;
  readonly #machine: string;
  readonly #ttlMs: number;
  readonly #now: () => number;
  #cache: { at: number; key: string; value: SplitRecipients } | null = null;

  constructor(options: { reads: GateChainReads; machineAddress: string; ttlMs?: number; now?: () => number }) {
    this.#reads = options.reads;
    this.#machine = options.machineAddress;
    this.#ttlMs = options.ttlMs ?? 10 * 60_000;
    this.#now = options.now ?? Date.now;
  }

  async recipients(creatorAddress: string): Promise<SplitRecipients> {
    const key = creatorAddress.toLowerCase();
    if (this.#cache && this.#cache.key === key && this.#now() - this.#cache.at < this.#ttlMs) return this.#cache.value;
    const [platformAddress, operatorAddress] = await Promise.all([this.#reads.platform(), this.#reads.operatorOf(this.#machine)]);
    const [creator, platform, operator] = await Promise.all([
      this.#reads.accountIdOf(key),
      this.#reads.accountIdOf(platformAddress),
      operatorAddress === null ? Promise.resolve(null) : this.#reads.accountIdOf(operatorAddress),
    ]);
    if (creator === null) throw new SplitError("the creator's account is not found");
    if (platform === null) throw new SplitError("the platform's account is not found");
    const value = { creator, platform, operator: operator ?? platform };
    this.#cache = { at: this.#now(), key, value };
    return value;
  }
}

/** One USDC transfer from the machine's account to several accounts, prepared (signed) once. */
export type PreparedTransfer = {
  /** The transaction id (dash form), known before it is sent. */
  txId: string;
  /** Sends it and waits for its receipt: true on SUCCESS, false when Hedera refused it. Throws when the outcome is unknown. */
  submit(): Promise<boolean>;
};

export interface UsdcTransfers {
  prepare(from: string, legs: readonly SplitLeg[]): Promise<PreparedTransfer>;
  /** The outcome of a transaction sent before: `success`, `failed`, or `unknown` (not on the mirror node yet). */
  status(txId: string): Promise<"success" | "failed" | "unknown">;
}

export type SplitJob = {
  /** The x402 settlement that paid the call (dash form). */
  paymentTx: string;
  /** The price paid (base units). */
  gross: bigint;
  /** What the call cost on chain (the AI plan), base units. */
  costs: bigint;
  creatorAddress: string;
  bps: SplitBps;
};

export type SplitDone = { paymentTx: string; txId: string; legs: SplitLeg[]; total: bigint; link: string };

/**
 * The queue of splits: one at a time, in order, each retried until done (an unknown outcome is
 * looked up first). Ledger line written once the transfer succeeded.
 */
export class Splitter {
  readonly #transfers: UsdcTransfers;
  readonly #recipients: RecipientBook;
  readonly #ledger: Pick<Ledger, "append">;
  readonly #account: () => string | null;
  readonly #base: "net" | "gross";
  readonly #log: Logger;
  readonly #retryMs: number;
  readonly #maxAttempts: number;
  readonly #now: () => number;
  readonly #queue: SplitJob[] = [];
  readonly #done = new Set<string>();
  readonly #history: SplitDone[] = [];
  #running: Promise<void> | null = null;
  #idle: Array<() => void> = [];

  constructor(options: {
    transfers: UsdcTransfers;
    recipients: RecipientBook;
    ledger: Pick<Ledger, "append">;
    /** The machine's account (`0.0.x`), once funded. */
    account: () => string | null;
    base: "net" | "gross";
    log: Logger;
    retryMs?: number;
    maxAttempts?: number;
    now?: () => number;
  }) {
    this.#transfers = options.transfers;
    this.#recipients = options.recipients;
    this.#ledger = options.ledger;
    this.#account = options.account;
    this.#base = options.base;
    this.#log = options.log;
    this.#retryMs = options.retryMs ?? 10_000;
    this.#maxAttempts = options.maxAttempts ?? 8;
    this.#now = options.now ?? Date.now;
  }

  /** The splits done, most recent last (for `GET /skill`). */
  get history(): readonly SplitDone[] {
    return this.#history;
  }

  get pending(): number {
    return this.#queue.length;
  }

  /** Queues the split of one settled payment (a payment is split once). */
  enqueue(job: SplitJob): void {
    if (this.#done.has(job.paymentTx) || this.#queue.some((j) => j.paymentTx === job.paymentTx)) return;
    this.#queue.push(job);
    this.#kick();
  }

  /** Resolves when the queue is empty (tests, shutdown). */
  async flush(): Promise<void> {
    if (this.#queue.length === 0 && this.#running === null) return;
    await new Promise<void>((resolve) => this.#idle.push(resolve));
  }

  #kick(): void {
    if (this.#running || this.#queue.length === 0) return;
    this.#running = this.#drain().finally(() => {
      this.#running = null;
      if (this.#queue.length > 0) this.#kick();
      else for (const resolve of this.#idle.splice(0)) resolve();
    });
  }

  async #drain(): Promise<void> {
    while (this.#queue.length > 0) {
      const job = this.#queue[0]!;
      await this.#split(job);
      this.#queue.shift();
    }
  }

  async #split(job: SplitJob): Promise<void> {
    const total = splitBase(job.gross, job.costs, this.#base);
    if (total === 0n) {
      this.#log.info("split.skipped", { reason: "nothing to share" });
      this.#done.add(job.paymentTx);
      return;
    }
    let sent: { prepared: PreparedTransfer; legs: SplitLeg[] } | null = null;
    for (let attempt = 1; attempt <= this.#maxAttempts; attempt++) {
      try {
        const from = this.#account();
        if (from === null) throw new SplitError("the machine's account is not known yet");
        if (sent !== null) {
          // the last attempt's outcome was unknown: never send a second transfer before knowing it
          const status = await this.#transfers.status(sent.prepared.txId);
          if (status === "success") return this.#record(job, sent.prepared.txId, total, sent.legs);
          if (status === "unknown") throw new SplitError("the last transfer's outcome is not known yet");
          sent = null;
        }
        const recipients = await this.#recipients.recipients(job.creatorAddress);
        const legs = splitLegs(total, job.bps, recipients);
        const prepared = await this.#transfers.prepare(from, legs);
        sent = { prepared, legs };
        const ok = await prepared.submit();
        if (ok) return this.#record(job, prepared.txId, total, legs);
        sent = null;
        this.#log.warn("split.refused", { attempt });
      } catch {
        this.#log.warn("split.failed", { attempt, unknown: sent !== null });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, this.#retryMs).unref?.());
    }
    this.#log.error("split.abandoned", { paymentTx: job.paymentTx });
  }

  #record(job: SplitJob, txId: string, total: bigint, legs: SplitLeg[]): void {
    this.#done.add(job.paymentTx);
    const at = Math.floor(this.#now() / 1000);
    const creatorLeg = legs.find((l) => l.role === "creator") ?? legs[0];
    try {
      this.#ledger.append(splitLedgerLine({ txId, total, counterparty: creatorLeg?.account ?? null, at }));
    } catch {
      this.#log.error("ledger.line.invalid", { kind: "split" });
    }
    this.#history.push({ paymentTx: job.paymentTx, txId, legs, total, link: hashscanTransactionUrl(txId) });
    if (this.#history.length > 50) this.#history.shift();
    this.#log.info("split.done", { tx: txId, total: formatUsdc(total), legs: legs.length });
  }
}

/** The ledger line of a split: USDC paid out by the machine, in one transaction. */
export function splitLedgerLine(input: { txId: string; total: bigint; counterparty: string | null; at: number }): LedgerLine {
  if (input.counterparty === null) throw new SplitError("a split line names the creator's account");
  return LedgerLineSchema.parse({
    kind: "usdc-cost",
    amount: input.total.toString(),
    asset: "USDC",
    counterparty: input.counterparty,
    txId: input.txId,
    receiptHash: null,
    at: input.at,
  });
}

/** Circle USDC on Hedera testnet (`0.0.429274`). */
export const SPLIT_TOKEN_ID = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
