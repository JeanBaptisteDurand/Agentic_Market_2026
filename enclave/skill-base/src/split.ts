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
 * - **Kept plan price** (`net` only, B15): when the machine could not buy its plan because it held
 *   less USDC than one plan, the gate keeps that plan's price out of the call's split, so the next
 *   call can buy it. The gate bounds it (at most one plan price held this way, see `SkillGate`);
 *   the split line's amount is then the price less the kept amount, and the line says so with
 *   the fixed code `reason: "plan-reserve"` and the amount it `kept` (never summed); `GET /skill`
 *   shows it too.
 * - Exact sums: creator and operator parts are rounded down, the platform takes the remainder;
 *   the parts always add up to the base.
 * - One `usdc-cost` line on `ledger-<agent>` per split (its transaction, the creator as the
 *   counterparty, the total paid out); the transaction on HashScan shows every recipient.
 * - A transfer whose outcome is unknown (the node did not answer) is looked up before it is ever
 *   sent again, so a part is never paid twice, and looked up for as long as the mirror node may
 *   still give an answer (Hedera's valid window is 180 s), not a fixed number of times.
 * - A transfer Hedera refuses (for example a recipient not associated with USDC) is tried again
 *   a few times only (each try signs a new transaction and pays its HBAR fee); then the split is
 *   kept in `failed`, shown in `GET /skill` and logged, never dropped silently, and
 *   `retryFailed()` queues it again (after the cause is fixed).
 * - The queue is in memory: a restart loses the pending splits (the ledger keeps the revenue
 *   lines, so they can be found again).
 */
import { formatUsdc, hashscanTransactionUrl, HEDERA_TESTNET_EXTERNAL, LedgerLineSchema, type LedgerLine, type UsdcCostReason } from "@am/sdk";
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
  /** `net` only: what the machine keeps for its next plan (B15), base units; 0 or absent otherwise. */
  kept?: bigint;
  creatorAddress: string;
  bps: SplitBps;
};

export type SplitDone = { paymentTx: string; txId: string; legs: SplitLeg[]; total: bigint; kept: bigint; link: string };

/** What a split shares: the base (`net` or `gross`), less what the machine keeps for its next plan (`net` only). */
export function splitTotal(job: Pick<SplitJob, "gross" | "costs" | "kept">, base: "net" | "gross"): bigint {
  if (base === "gross") return job.gross;
  const kept = job.kept !== undefined && job.kept > 0n ? job.kept : 0n;
  return splitBase(job.gross, job.costs + kept, "net");
}

/** A split given up for now: `refused` (Hedera refused it each time), `error` (recipients, account…), `outcome-unknown` (the mirror node never answered). */
export type SplitFailed = { job: SplitJob; reason: "refused" | "error" | "outcome-unknown"; txId: string | null; at: number };

/**
 * The queue of splits: one at a time, in order (an unknown outcome is looked up before anything
 * else is sent). Ledger line written once the transfer succeeded; a split given up is kept in
 * `failed`.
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
  readonly #maxRefusals: number;
  readonly #unknownMaxMs: number;
  readonly #now: () => number;
  readonly #queue: Array<SplitJob & { lookupFirst?: { txId: string; legs: SplitLeg[] } }> = [];
  readonly #done = new Set<string>();
  readonly #history: SplitDone[] = [];
  readonly #failed: Array<SplitFailed & { legs: SplitLeg[] | null }> = [];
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
    /** Errors before anything is sent (recipients, account) before the split is kept in `failed`. */
    maxAttempts?: number;
    /** Transfers refused by Hedera before the split is kept in `failed` (each one pays a fee). */
    maxRefusals?: number;
    /** How long an unknown outcome is looked up before the split is kept in `failed` (ms). */
    unknownMaxMs?: number;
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
    this.#maxRefusals = options.maxRefusals ?? 3;
    this.#unknownMaxMs = options.unknownMaxMs ?? 15 * 60_000;
    this.#now = options.now ?? Date.now;
  }

  /** The splits given up for now (for `GET /skill` and the operator). */
  get failed(): readonly SplitFailed[] {
    return this.#failed.map(({ legs: _legs, ...f }) => f);
  }

  /** Queues the failed splits again; one whose outcome was unknown is looked up before anything is sent. */
  retryFailed(): number {
    const again = this.#failed.splice(0);
    for (const f of again) {
      if (this.#done.has(f.job.paymentTx)) continue;
      this.#queue.push(f.reason === "outcome-unknown" && f.txId !== null && f.legs !== null ? { ...f.job, lookupFirst: { txId: f.txId, legs: f.legs } } : f.job);
    }
    this.#kick();
    return again.length;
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
    if (this.#done.has(job.paymentTx) || this.#queue.some((j) => j.paymentTx === job.paymentTx) || this.#failed.some((f) => f.job.paymentTx === job.paymentTx)) return;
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

  async #split(job: SplitJob & { lookupFirst?: { txId: string; legs: SplitLeg[] } }): Promise<void> {
    const total = splitTotal(job, this.#base);
    if (total === 0n) {
      this.#log.info("split.skipped", { reason: "nothing to share", kept: (job.kept ?? 0n).toString() });
      this.#done.add(job.paymentTx);
      return;
    }
    const { lookupFirst, ...plain } = job;
    // a transfer sent whose outcome is not known yet: never send another before knowing it
    let sent: { txId: string; legs: SplitLeg[]; since: number } | null = lookupFirst ? { ...lookupFirst, since: this.#now() } : null;
    let errors = 0;
    let refusals = 0;
    for (;;) {
      if (sent !== null) {
        let status: "success" | "failed" | "unknown";
        try {
          status = await this.#transfers.status(sent.txId);
        } catch {
          status = "unknown";
        }
        if (status === "success") return this.#record(plain, sent.txId, total, sent.legs);
        if (status === "unknown") {
          if (this.#now() - sent.since > this.#unknownMaxMs) return this.#fail(plain, "outcome-unknown", sent.txId, sent.legs);
          await this.#sleep();
          continue;
        }
        // it did not run: as a refusal
        sent = null;
        if (++refusals >= this.#maxRefusals) return this.#fail(plain, "refused", null, null);
      }
      let prepared: PreparedTransfer | null = null;
      let legs: SplitLeg[] = [];
      try {
        const from = this.#account();
        if (from === null) throw new SplitError("the machine's account is not known yet");
        const recipients = await this.#recipients.recipients(plain.creatorAddress);
        legs = splitLegs(total, plain.bps, recipients);
        prepared = await this.#transfers.prepare(from, legs);
      } catch {
        this.#log.warn("split.failed", { attempt: errors + 1 });
        if (++errors >= this.#maxAttempts) return this.#fail(plain, "error", null, null);
        await this.#sleep();
        continue;
      }
      let ok: boolean;
      try {
        ok = await prepared.submit();
      } catch {
        // sent, outcome unknown: looked up before anything else is sent
        this.#log.warn("split.unknown", { tx: prepared.txId });
        sent = { txId: prepared.txId, legs, since: this.#now() };
        await this.#sleep();
        continue;
      }
      if (ok) return this.#record(plain, prepared.txId, total, legs);
      this.#log.warn("split.refused", { attempt: refusals + 1 });
      if (++refusals >= this.#maxRefusals) return this.#fail(plain, "refused", prepared.txId, null);
      await this.#sleep();
    }
  }

  #sleep(): Promise<void> {
    return new Promise<void>((resolve) => setTimeout(resolve, this.#retryMs).unref?.());
  }

  #fail(job: SplitJob, reason: SplitFailed["reason"], txId: string | null, legs: SplitLeg[] | null): void {
    this.#failed.push({ job, reason, txId, at: Math.floor(this.#now() / 1000), legs });
    if (this.#failed.length > 200) this.#failed.shift();
    this.#log.error("split.kept.failed", { paymentTx: job.paymentTx, reason, ...(txId ? { tx: txId } : {}) });
  }

  #record(job: SplitJob, txId: string, total: bigint, legs: SplitLeg[]): void {
    this.#done.add(job.paymentTx);
    const at = Math.floor(this.#now() / 1000);
    const creatorLeg = legs.find((l) => l.role === "creator") ?? legs[0];
    const kept = this.#base === "net" && job.kept !== undefined && job.kept > 0n ? job.kept : 0n;
    try {
      this.#ledger.append(splitLedgerLine({ txId, total, counterparty: creatorLeg?.account ?? null, at, kept }));
    } catch {
      this.#log.error("ledger.line.invalid", { kind: "split" });
    }
    this.#history.push({ paymentTx: job.paymentTx, txId, legs, total, kept, link: hashscanTransactionUrl(txId) });
    if (this.#history.length > 50) this.#history.shift();
    this.#log.info("split.done", { tx: txId, total: formatUsdc(total), legs: legs.length, ...(kept > 0n ? { keptForPlan: formatUsdc(kept) } : {}) });
  }
}

/**
 * The ledger line of a split: USDC paid out by the machine, in one transaction. When the gate kept
 * the plan price out of this split (`kept` > 0), the line says it with the fixed code
 * `plan-reserve` and the amount kept (sdk `USDC_COST_REASONS`); `amount` stays what was paid out.
 */
export function splitLedgerLine(input: { txId: string; total: bigint; counterparty: string | null; at: number; kept?: bigint }): LedgerLine {
  if (input.counterparty === null) throw new SplitError("a split line names the creator's account");
  const kept = input.kept !== undefined && input.kept > 0n ? input.kept : 0n;
  return LedgerLineSchema.parse({
    kind: "usdc-cost",
    amount: input.total.toString(),
    asset: "USDC",
    counterparty: input.counterparty,
    txId: input.txId,
    receiptHash: null,
    at: input.at,
    ...(kept > 0n ? { reason: "plan-reserve" satisfies UsdcCostReason, kept: kept.toString() } : {}),
  });
}

/** Circle USDC on Hedera testnet (`0.0.429274`). */
export const SPLIT_TOKEN_ID = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
