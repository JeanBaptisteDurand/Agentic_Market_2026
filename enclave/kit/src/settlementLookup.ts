/**
 * Did the payer's own transfer land? (docs/chaos.md § 3, C1.) An x402 payment on Hedera is a transfer the
 * payer signed, with its own transaction id; the facilitator only co-signs and submits it. When the
 * facilitator's answer is lost (a time-out after it submitted, a 5xx, a "receipt could not be obtained"),
 * the transfer may have gone through: the machine then asks the mirror node for that transaction id before
 * telling the payer anything. A transfer that succeeded and moved exactly the price from the payer to the
 * machine's account is a settlement: the call is answered and charged once, as if the facilitator had said so.
 *
 * Only the payer's plain transfer counts: a mirror record with a `nonce` other than 0 or the `scheduled` flag is
 * another transaction (a twin of the payment that Hedera refused at precheck has the same id without its suffix,
 * and must never be credited the original transfer: review of the look-up, 4/12, finding 1). The payer must be
 * the account debited: a payer named by its EVM address is resolved to its `0.0.x` account first.
 *
 * Verdicts: `landed` (that transaction succeeded and paid the price to `payTo`, debited from `payer`, reaching
 * consensus at or after `notBefore`: this settle attempt), `earlier` (the same payment reached consensus before
 * this attempt started: a payment settled once and presented again, e.g. after the machine's replay memory or a
 * restart, which Hedera refused as a duplicate: never a new settlement), `failed` (the mirror node shows it,
 * failed or moving other amounts: not this payment), `absent` (not on the mirror node by the deadline),
 * `unknown` (the mirror node did not answer its last ask).
 */
import { fromLongZeroAddress, isEntityId } from "@am/sdk";
import { normalizeTransactionId } from "./ids.ts";

export type SettlementLookupInput = {
  /** The payer's transaction id (any form `normalizeTransactionId` reads). */
  transactionId: string;
  /** The machine's account (`0.0.x`), the payment's `payTo`. */
  payTo: string;
  /** The payer as the facilitator's `/verify` named it: a `0.0.x` account or an EVM address. */
  payer: string;
  /**
   * The payer's `0.0.x` account when `payer` is an EVM address (the machine resolved it already). Without it, an
   * EVM payer is resolved on the mirror node (`mirrorSettlementLookup`); a payer that cannot be resolved is never
   * credited a transfer.
   */
  payerAccount?: string | null;
  /** The token (`0.0.x`) and its base units. */
  asset: string;
  amount: bigint;
  /**
   * The earliest consensus time (ms since the epoch) of a transfer this settle attempt could have made: the
   * attempt's start, minus a small clock allowance. A record before it is an earlier settlement of the same
   * payment (verdict `earlier`), never this one (review of the chaos lane, finding 1).
   */
  notBefore: number;
  /** Ask until then (ms since the epoch); at least one look-up is made. */
  deadline: number;
};

export type SettlementLookupVerdict = "landed" | "earlier" | "failed" | "absent" | "unknown";
/** A verdict with the consensus time (ms since the epoch) of the record it was judged on, when there was one. */
export type SettlementLookupResult = { verdict: SettlementLookupVerdict; consensusAt: number | null };
export type SettlementLookup = (input: SettlementLookupInput) => Promise<SettlementLookupVerdict | SettlementLookupResult>;

type Transfer = { token_id?: unknown; account?: unknown; amount?: unknown };
type MirrorTx = { transaction_id?: unknown; nonce?: unknown; scheduled?: unknown; result?: unknown; consensus_timestamp?: unknown; token_transfers?: Transfer[] | null };

/** The payer's `0.0.x` account from what is known without asking: its id, the given account, or its long-zero address; else null. */
export function payerAccountOf(input: Pick<SettlementLookupInput, "payer" | "payerAccount">): string | null {
  if (typeof input.payerAccount === "string" && isEntityId(input.payerAccount)) return input.payerAccount;
  if (isEntityId(input.payer)) return input.payer;
  if (/^0x[0-9a-fA-F]{40}$/.test(input.payer)) return fromLongZeroAddress(input.payer);
  return null;
}

/** A mirror node consensus timestamp (`seconds.nanos`) in ms since the epoch, or null. */
export function consensusMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,12})(?:\.(\d{1,9}))?$/.exec(value);
  if (m === null) return null;
  return Number(m[1]) * 1000 + Math.floor(Number((m[2] ?? "0").padEnd(9, "0")) / 1_000_000);
}

/** The verdict of one mirror node answer for `GET /api/v1/transactions/<id>` (null: not found). */
export function judgeSettlement(json: unknown, input: Omit<SettlementLookupInput, "deadline">): "landed" | "earlier" | "failed" | "absent" {
  return judgeSettlementRecord(json, input).verdict;
}

/** `judgeSettlement`, with the consensus time of the record that decided it (`landed`, `earlier`), else null. */
export function judgeSettlementRecord(json: unknown, input: Omit<SettlementLookupInput, "deadline">): { verdict: "landed" | "earlier" | "failed" | "absent"; consensusAt: number | null } {
  const id = normalizeTransactionId(input.transactionId);
  const list = (json as { transactions?: MirrorTx[] } | null)?.transactions;
  if (id === null || !Array.isArray(list)) return { verdict: "absent", consensusAt: null };
  const mine = list.filter((t) => typeof t.transaction_id === "string" && t.transaction_id === id);
  if (mine.length === 0) return { verdict: "absent", consensusAt: null };
  // the payer's own account; never "one account paid the price": another payer's transfer is not this payment
  const payer = payerAccountOf(input);
  let earlier: number | null = null;
  for (const t of mine) {
    if (t.result !== "SUCCESS") continue;
    // the payer's plain transfer only: a nonce or the scheduled flag is another transaction under the same id
    if (t.nonce !== 0 || t.scheduled !== false) continue;
    const net = new Map<string, bigint>();
    for (const move of t.token_transfers ?? []) {
      if (move.token_id !== input.asset || typeof move.account !== "string") continue;
      let amount: bigint;
      try {
        amount = BigInt(move.amount as string | number);
      } catch {
        continue;
      }
      net.set(move.account, (net.get(move.account) ?? 0n) + amount);
    }
    if (net.get(input.payTo) !== input.amount) continue;
    if (payer === null || net.get(payer) !== -input.amount) continue;
    // the same transaction id settled before this attempt: a replay Hedera refused, not this settlement
    const at = consensusMs(t.consensus_timestamp);
    if (at === null) continue;
    if (at >= input.notBefore) return { verdict: "landed", consensusAt: at };
    earlier = at;
  }
  return earlier !== null ? { verdict: "earlier", consensusAt: earlier } : { verdict: "failed", consensusAt: null };
}

/**
 * Asks the mirror node (`getJson`: the sdk's mirror client, null on 404) every `everyMs` until the deadline,
 * at least once. A missing transaction may still appear (the mirror node lags consensus by seconds). The
 * verdict is the last ask's: a 404, then no answer until the deadline, is `unknown` (the transfer may have
 * landed since), never `absent` (review of the look-up, 4/12, finding 3). A payer named by its EVM address
 * without a known account is resolved first (`GET /api/v1/accounts/<0x…>`); one the mirror node does not know
 * is `failed`.
 */
export function mirrorSettlementLookup(options: {
  mirror: { getJson(path: string): Promise<unknown> };
  everyMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): (input: SettlementLookupInput) => Promise<SettlementLookupResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const everyMs = options.everyMs ?? 2_000;
  return async (input) => {
    const id = normalizeTransactionId(input.transactionId);
    const result = (verdict: SettlementLookupVerdict): SettlementLookupResult => ({ verdict, consensusAt: null });
    if (id === null) return result("unknown");
    let payerAccount = payerAccountOf(input);
    let last: SettlementLookupVerdict = "unknown";
    for (;;) {
      try {
        if (payerAccount === null) {
          if (!/^0x[0-9a-fA-F]{40}$/.test(input.payer)) return result("failed");
          const account = ((await options.mirror.getJson(`/api/v1/accounts/${input.payer}`)) as { account?: unknown } | null)?.account;
          if (!isEntityId(account)) return result("failed"); // no such account: it paid nothing
          payerAccount = account;
        }
        const judged = judgeSettlementRecord(await options.mirror.getJson(`/api/v1/transactions/${id}`), { ...input, payerAccount });
        if (judged.verdict !== "absent") return judged; // a transaction the mirror node shows is final
        last = "absent";
      } catch {
        // the mirror node did not answer: asked again until the deadline; if this was the last ask, unknown
        last = "unknown";
      }
      if (now() + everyMs > input.deadline) return result(last);
      await sleep(everyMs);
    }
  };
}
