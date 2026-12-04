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
 * - transfers to our own accounts and to our machines are not followed (a payment to a machine is
 *   revenue, already classified by its ledger line);
 * - an account's own payments to our agents do not reduce what it can move on: the faucet's money
 *   may be counted twice as funded by us, never once as external (the honest side of I12);
 * - bounded: `FOLLOW_MAX_ACCOUNTS` accounts followed, `FOLLOW_MAX_HOPS` hops from a grant; each
 *   followed account is read from its first tainted transfer on.
 */
import type { TokenTransfer } from "./chain.ts";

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
 * undefined when it is not read yet.
 */
export function followFaucetMoney(input: {
  grants: ReadonlyMap<string, { amount: bigint; from: string | null }>;
  transfersOf: (account: string) => readonly TokenTransfer[] | undefined;
  excluded: (account: string) => boolean;
  maxHops?: number;
  maxAccounts?: number;
}): { moved: Map<string, bigint>; follow: FollowedAccount[] } {
  const maxHops = input.maxHops ?? FOLLOW_MAX_HOPS;
  const maxAccounts = input.maxAccounts ?? FOLLOW_MAX_ACCOUNTS;
  const tainted = new Map<string, bigint>();
  const moved = new Map<string, bigint>();
  const follow = new Map<string, FollowedAccount>();
  for (const [account, grant] of input.grants) {
    tainted.set(account, (tainted.get(account) ?? 0n) + grant.amount);
    if (follow.size < maxAccounts && !follow.has(account)) follow.set(account, { account, depth: 0, from: grant.from });
  }
  // breadth first: each account moves its taint on once, at its first (shortest) depth
  const queue = [...follow.values()];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    if (at.depth >= maxHops) continue;
    const transfers = input.transfersOf(at.account);
    if (transfers === undefined) continue;
    let left = tainted.get(at.account) ?? 0n;
    for (const t of [...transfers].sort((a, b) => (a.consensusTimestamp < b.consensusTimestamp ? -1 : a.consensusTimestamp > b.consensusTimestamp ? 1 : 0))) {
      if (left <= 0n) break;
      if (t.to === at.account || input.excluded(t.to) || t.amount <= 0n) continue;
      const amount = t.amount < left ? t.amount : left;
      left -= amount;
      tainted.set(t.to, (tainted.get(t.to) ?? 0n) + amount);
      // a served account that also got another's faucet money is funded by us for both
      moved.set(t.to, (moved.get(t.to) ?? 0n) + amount);
      if (!follow.has(t.to) && follow.size < maxAccounts) {
        const next = { account: t.to, depth: at.depth + 1, from: t.consensusTimestamp };
        follow.set(t.to, next);
        queue.push(next);
      }
    }
  }
  return { moved, follow: [...follow.values()] };
}
