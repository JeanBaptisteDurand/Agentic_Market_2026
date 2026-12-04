/**
 * The settlement audit (red team goal 5, remains 4; docs/security-review.md): a sealed machine
 * writes a revenue line when its facilitator says a payment settled. A dishonest facilitator could
 * report a settlement that never happened, and the line would count as revenue. So the indexer,
 * which is what counts revenue (the machines' HCS lines cannot be taken back), reads each line's
 * settlement transaction on the mirror node and counts a line only when that transaction:
 * - exists and succeeded (`result: SUCCESS`);
 * - credited the machine's own account with Circle USDC, and debited the line's payer (its
 *   counterparty) with it. The lines that name one transaction (one x402 call, one gateway pack
 *   and its calls, one skill credit), on every ledger, are taken in consensus order: a line is
 *   verified while the verified lines of its machine before it plus itself stay within what the
 *   transaction credited that machine, and the verified lines of its payer (on any ledger) within
 *   what it debited that payer (red team 2, A1); past that, it is refused,
 *   and it takes nothing from the lines after it (review of 4/12, finding 4: a fake line naming a
 *   pack a stranger bought, or claiming more than it paid, is refused; the honest lines before it
 *   are never flipped). So the revenue counted from one transaction never exceeds what it moved
 *   from each payer to the machine.
 *
 * Verdicts: `verified` (counted), `pending` (not counted yet: not read yet, or not shown yet while
 * no look-up made after `graceSeconds` from the line has missed it), `refused` (shown and not
 * crediting the price, failed, or missed by a look-up made after the grace: flagged on the row and
 * never counted). A transaction seen on the mirror node is final (its record does not change); one
 * not seen is asked again on the next refreshes, until `maxMisses` look-ups after the grace have
 * missed it (then final, never asked again). Each refresh asks `maxLookups` at most, the
 * transactions never asked first (oldest line first), then the others (review of 4/12, finding 5:
 * after a restart or with a backlog, revenue waits as `pending`, and missing settlements cannot
 * starve the new ones). A mirror node error leaves the verdict as it was.
 */
import { isDashTransactionId } from "@am/sdk";
import { z } from "zod";
import type { Mirror } from "./chain.ts";

/** Seconds a line waits for its settlement to appear on the mirror node before a miss refuses it (Hedera's longest valid window, 180 s). */
export const SETTLEMENT_GRACE_SECONDS = 180;
/** Mirror node look-ups per refresh at most. */
export const SETTLEMENT_LOOKUPS_PER_REFRESH = 100;
/** Look-ups after the grace that missed a transaction before it is never asked again. */
export const SETTLEMENT_MAX_MISSES = 3;
/** Mirror node look-ups at once. */
const LOOKUPS_AT_ONCE = 8;

export type SettlementVerdict = { status: "verified" | "pending" | "refused"; reason: string | null };

/**
 * One revenue line naming the transaction, in consensus order across every ledger that names it;
 * `account`: the account of the machine that wrote it (else the call's `account`).
 */
export type AuditedLine = { account?: string | null; counterparty: string | null; amount: bigint; at: number };

const TransactionSchema = z.object({
  transactions: z.array(
    z.object({
      transaction_id: z.string(),
      result: z.string(),
      token_transfers: z
        .array(z.object({ token_id: z.string(), account: z.string(), amount: z.union([z.number(), z.string()]) }))
        .nullable()
        .optional(),
    }),
  ),
});

/** What the mirror node showed of one transaction: the USDC it credited to and debited from each account (successful only). */
type Observation = { success: boolean; credited: Map<string, bigint>; debited: Map<string, bigint> };

/** What is known of one transaction: seen (final), or how often it was asked and missed. */
type Lookup = { seen: Observation | null; asked: number; missesAfterGrace: number; final: boolean };

const toBigInt = (v: number | string): bigint | null => {
  try {
    return typeof v === "number" ? (Number.isSafeInteger(v) ? BigInt(v) : null) : /^-?\d{1,30}$/.test(v) ? BigInt(v) : null;
  } catch {
    return null;
  }
};

export class SettlementAudit {
  readonly #tokenId: string;
  readonly #graceSeconds: number;
  readonly #maxLookups: number;
  readonly #maxMisses: number;
  /** By transaction id (dash form). */
  readonly #known = new Map<string, Lookup>();
  /** Look-ups made (tests, health). */
  lookups = 0;

  constructor(options: { tokenId: string; graceSeconds?: number; maxLookups?: number; maxMisses?: number }) {
    this.#tokenId = options.tokenId;
    this.#graceSeconds = options.graceSeconds ?? SETTLEMENT_GRACE_SECONDS;
    this.#maxLookups = options.maxLookups ?? SETTLEMENT_LOOKUPS_PER_REFRESH;
    this.#maxMisses = options.maxMisses ?? SETTLEMENT_MAX_MISSES;
  }

  #lookup(txId: string): Lookup {
    let known = this.#known.get(txId);
    if (known === undefined) {
      known = { seen: null, asked: 0, missesAfterGrace: 0, final: false };
      this.#known.set(txId, known);
    }
    return known;
  }

  /**
   * Reads the settlements not settled yet: the transactions never asked first, then the others,
   * each group oldest line first, `maxLookups` at most, a few at once. `now`: Unix seconds. Never throws.
   */
  async refresh(mirror: Mirror, items: ReadonlyArray<{ txId: string | null; at: number }>, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
    const oldest = new Map<string, number>();
    for (const i of items) {
      if (i.txId === null || !isDashTransactionId(i.txId)) continue;
      oldest.set(i.txId, Math.min(oldest.get(i.txId) ?? i.at, i.at));
    }
    const open = [...oldest].filter(([tx]) => {
      const known = this.#known.get(tx);
      return known === undefined || (known.seen === null && !known.final);
    });
    const asked = (tx: string) => (this.#known.get(tx)?.asked ?? 0) > 0;
    open.sort(([ta, a], [tb, b]) => Number(asked(ta)) - Number(asked(tb)) || a - b);
    const wanted = open.slice(0, this.#maxLookups);
    let next = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const [txId, at] = wanted[next++]!;
        await this.#read(mirror, txId, now > at + this.#graceSeconds);
      }
    };
    await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, wanted.length) }, worker));
  }

  async #read(mirror: Mirror, txId: string, afterGrace: boolean): Promise<void> {
    const known = this.#lookup(txId);
    known.asked++;
    this.lookups++;
    const missed = () => {
      if (!afterGrace) return;
      known.missesAfterGrace++;
      if (known.missesAfterGrace >= this.#maxMisses) known.final = true;
    };
    try {
      const json = await mirror.getJson(`/api/v1/transactions/${txId}`);
      if (json === null) return missed();
      const parsed = TransactionSchema.safeParse(json);
      if (!parsed.success) return;
      const mine = parsed.data.transactions.filter((t) => t.transaction_id === txId);
      if (mine.length === 0) return missed();
      const credited = new Map<string, bigint>();
      const debited = new Map<string, bigint>();
      let success = false;
      for (const t of mine) {
        if (t.result !== "SUCCESS") continue;
        success = true;
        for (const move of t.token_transfers ?? []) {
          const amount = toBigInt(move.amount);
          if (move.token_id !== this.#tokenId || amount === null || amount === 0n) continue;
          const side = amount > 0n ? credited : debited;
          side.set(move.account, (side.get(move.account) ?? 0n) + (amount > 0n ? amount : -amount));
        }
      }
      known.seen = { success, credited, debited };
    } catch {
      // a mirror node error: asked again on the next refresh, the verdict unchanged
    }
  }

  /**
   * The verdicts of the revenue lines that name `txId`, in consensus order across every ledger
   * (red team 2, A1: one transaction paying two machines; each payer's debit is counted once in
   * all, each machine's credit once for its own lines); `account`: the machine's account of the
   * lines that do not name theirs; `now`: the indexer's time (Unix seconds).
   */
  verdicts(input: { account?: string | null; txId: string | null; lines: readonly AuditedLine[]; now: number }): SettlementVerdict[] {
    const all = (v: SettlementVerdict) => input.lines.map(() => v);
    if (input.txId === null || !isDashTransactionId(input.txId)) return all({ status: "refused", reason: "no settlement transaction" });
    const accountOf = (line: AuditedLine): string | null => (line.account !== undefined ? line.account : (input.account ?? null));
    const unknownAccount: SettlementVerdict = { status: "pending", reason: "the machine's account is not known yet" };
    const known = this.#known.get(input.txId);
    const seen = known?.seen ?? null;
    if (seen === null) {
      if ((known?.missesAfterGrace ?? 0) > 0) return all({ status: "refused", reason: "the settlement is not on the mirror node" });
      const oldest = Math.min(...input.lines.map((l) => l.at));
      const waiting: SettlementVerdict =
        (known?.asked ?? 0) === 0 && input.now - oldest > this.#graceSeconds
          ? { status: "pending", reason: "the settlement has not been read on the mirror node yet" }
          : { status: "pending", reason: "the settlement is not on the mirror node yet" };
      return input.lines.map((line) => (accountOf(line) === null ? unknownAccount : waiting));
    }
    if (!seen.success) return all({ status: "refused", reason: "the settlement transaction failed" });
    const countedFor = new Map<string, bigint>();
    const byPayer = new Map<string, bigint>();
    return input.lines.map((line) => {
      const account = accountOf(line);
      if (account === null) return unknownAccount;
      const credited = seen.credited.get(account) ?? 0n;
      if (credited === 0n) return { status: "refused", reason: "the settlement did not credit the machine's account" };
      const counted = countedFor.get(account) ?? 0n;
      if (counted + line.amount > credited) return { status: "refused", reason: "the settlement credited the machine less than its lines claim" };
      const payer = line.counterparty;
      const paid = payer === null ? 0n : (seen.debited.get(payer) ?? 0n);
      const before = payer === null ? 0n : (byPayer.get(payer) ?? 0n);
      if (payer === null || before + line.amount > paid) return { status: "refused", reason: "the settlement was not paid by the line's payer" };
      countedFor.set(account, counted + line.amount);
      byPayer.set(payer, before + line.amount);
      return { status: "verified", reason: null };
    });
  }
}
