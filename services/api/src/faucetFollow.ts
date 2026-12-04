/**
 * Faucet money moved on (red team goal 5, remains 5; invariant I12): the indexer marks as "funded
 * by us" the payments of an address our faucet served, up to what it got. Without more, a visitor
 * who sends the faucet's USDC to a second account, and pays our agents from there, would make our
 * own money count as **external** revenue (the "Most Profitable Agent" claim). So the indexer
 * follows each grant's USDC on the mirror node to the accounts it was sent to, and marks their
 * payments funded by us up to that amount, hop after hop (`FOLLOW_MAX_HOPS`).
 *
 * The rule, on public data only (anyone can redo it):
 * - an account's **tainted** amount is what our faucet gave it, plus what tainted accounts moved to
 *   it; it moves on, transfer after transfer (time order), at most what it holds tainted and has
 *   not moved yet;
 * - transfers to our own accounts are not followed; a payment to one of our machines is revenue
 *   (already classified by its ledger line), but the machine moves the taint on with its own
 *   transfers to accounts that are not ours (a skill's split to an outside creator; red team 2);
 * - an account's own payments to our agents do not reduce what it can move on: the faucet's money
 *   may be counted twice as funded by us, never once as external (the honest side of I12); but what
 *   it passes to our machines, in all its payments, is at most the taint it ever received (a 1 USDC
 *   grant paid a hundred times over with clean money puts 1 USDC of taint on the machine, not 100);
 * - the taint moves in time order over every transfer read, whichever account was read first;
 * - bounded: `FOLLOW_MAX_ACCOUNTS` accounts followed (the grants first, then those that received the
 *   most taint), `FOLLOW_MAX_HOPS` hops from a grant; each followed account is read from its first
 *   tainted receipt on. Beyond the bounds, and through another asset (HBAR, a swap), the taint is
 *   lost: docs/security-review-2.md, goal 3, "What remains".
 */
import type { TokenTransfer } from "./chain.ts";
import { compareTimestamps } from "./events.ts";

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** Hops followed from a faucet grant (the faucet → A is hop 0; A → B is hop 1…). */
export const FOLLOW_MAX_HOPS = 3;
/** Accounts followed at most (the faucet serves 40 a day: weeks of grants and their first moves). */
export const FOLLOW_MAX_ACCOUNTS = 500;
/** Each followed account is read again at most this often (s): money moved on is seen within a minute. */
export const FOLLOW_POLL_SECONDS = 60;
/** Followed accounts read per refresh at most (the mirror node's load). */
export const FOLLOW_POLLS_PER_REFRESH = 40;

export type FollowedAccount = {
  account: string;
  /** Hops from a faucet grant (0: served by the faucet). */
  depth: number;
  /** The consensus timestamp from which its transfers matter (its first tainted receipt); null: all. */
  from: string | null;
};

/**
 * What the faucet's money reached: what tainted accounts moved to each account (`moved`, on top
 * of the account's own grant), and the accounts to follow (`follow`, the grants included).
 * `transfersOf(account)`: the account's outgoing USDC transfers read so far (time order), or
 * undefined when it is not read yet. `passThrough(account)`: our machines; a payment to one is
 * revenue (it does not reduce what its payer can move on), but the machine moves the taint on with
 * its own transfers (a skill's split to an outside creator: red team 2, T5).
 *
 * The taint moves in one sweep of every known transfer in time order (red team 2, T1): what an
 * account receives is available to its later transfers, whichever account was read first. The
 * accounts to read are the grants first, then the others by the taint they received, the largest
 * first (T3: dust sent to many accounts cannot fill the places), each from its first tainted
 * receipt (T2).
 */
export function followFaucetMoney(input: {
  grants: ReadonlyMap<string, { amount: bigint; from: string | null }>;
  transfersOf: (account: string) => readonly TokenTransfer[] | undefined;
  excluded: (account: string) => boolean;
  passThrough?: (account: string) => boolean;
  maxHops?: number;
  maxAccounts?: number;
}): { moved: Map<string, bigint>; follow: FollowedAccount[] } {
  const maxHops = input.maxHops ?? FOLLOW_MAX_HOPS;
  const maxAccounts = input.maxAccounts ?? FOLLOW_MAX_ACCOUNTS;
  const passThrough = input.passThrough ?? (() => false);
  // The grants: always followed first (in their order), as many as the places allow.
  const grantFollow: FollowedAccount[] = [];
  for (const [account, grant] of input.grants) {
    if (grantFollow.length >= maxAccounts) break;
    grantFollow.push({ account, depth: 0, from: grant.from });
  }
  let follow = grantFollow;
  let moved = new Map<string, bigint>();
  // A few rounds: the accounts read decide which transfers count, and the transfers decide the
  // accounts to read. Each round sweeps from scratch; the set read only changes a bounded number of times.
  for (let round = 0; round <= maxHops + 2; round++) {
    const read = new Map(follow.map((f) => [f.account, f]));
    const events: Array<{ sender: string; transfer: TokenTransfer }> = [];
    for (const f of follow) {
      if (f.depth >= maxHops) continue;
      for (const transfer of input.transfersOf(f.account) ?? []) events.push({ sender: f.account, transfer });
    }
    events.sort((a, b) => compareTimestamps(a.transfer.consensusTimestamp, b.transfer.consensusTimestamp) || (a.sender < b.sender ? -1 : a.sender > b.sender ? 1 : 0));
    const left = new Map<string, bigint>();
    // all the taint each account ever received, and what it passed to our machines: an account
    // passes to our machines, in all, at most the taint it received (review of red team 2)
    const received = new Map<string, bigint>();
    const passed = new Map<string, bigint>();
    for (const [account, grant] of input.grants) {
      left.set(account, (left.get(account) ?? 0n) + grant.amount);
      received.set(account, (received.get(account) ?? 0n) + grant.amount);
    }
    moved = new Map();
    const reached = new Map<string, { depth: number; from: string; received: bigint }>();
    for (const { sender, transfer } of events) {
      const to = transfer.to;
      if (to === sender || transfer.amount <= 0n) continue;
      const through = passThrough(to);
      if (!through && input.excluded(to)) continue;
      const held = left.get(sender) ?? 0n;
      // to our machine: at most the taint the sender received and has not passed to our machines yet
      const cap = through ? min(held, (received.get(sender) ?? 0n) - (passed.get(sender) ?? 0n)) : held;
      if (cap <= 0n) continue;
      const amount = min(transfer.amount, cap);
      // a payment to our machine is revenue: its payer keeps what it can move on (counted twice, never external)
      if (through) passed.set(sender, (passed.get(sender) ?? 0n) + amount);
      else left.set(sender, held - amount);
      left.set(to, (left.get(to) ?? 0n) + amount);
      received.set(to, (received.get(to) ?? 0n) + amount);
      moved.set(to, (moved.get(to) ?? 0n) + amount);
      const depth = read.get(sender)!.depth + 1;
      const r = reached.get(to);
      if (r === undefined) reached.set(to, { depth, from: transfer.consensusTimestamp, received: amount });
      else {
        r.depth = Math.min(r.depth, depth);
        if (compareTimestamps(transfer.consensusTimestamp, r.from) < 0) r.from = transfer.consensusTimestamp;
        r.received += amount;
      }
    }
    // The accounts to read next: the grants, then the others, those that received the most taint first.
    const grantsSet = new Set(grantFollow.map((f) => f.account));
    const others = [...reached]
      .filter(([account, r]) => !grantsSet.has(account) && r.depth <= maxHops)
      .sort(([a, ra], [b, rb]) => Number(ra.depth >= maxHops) - Number(rb.depth >= maxHops) || (rb.received > ra.received ? 1 : rb.received < ra.received ? -1 : 0) || compareTimestamps(ra.from, rb.from) || (a < b ? -1 : 1))
      .slice(0, Math.max(0, maxAccounts - grantFollow.length))
      .map(([account, r]) => ({ account, depth: r.depth, from: r.from }));
    // in reading order: by depth, then by first tainted receipt
    others.sort((a, b) => a.depth - b.depth || compareTimestamps(a.from, b.from) || (a.account < b.account ? -1 : 1));
    const next = [...grantFollow, ...others];
    const same = next.length === follow.length && next.every((f, i) => f.account === follow[i]!.account && f.depth === follow[i]!.depth && f.from === follow[i]!.from);
    follow = next;
    if (same) break;
  }
  return { moved, follow };
}
