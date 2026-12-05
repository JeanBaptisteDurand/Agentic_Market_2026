/**
 * The creators' pool, rule v1 (docs/tokenomics.md): one pure function, no I/O. Every input is read
 * from Hedera (the platform account's Circle USDC, `SkillRegistry`, `ReceiptVotes`, the skill
 * machines' ledger topics and their settlements on the mirror node), so anyone can recompute an
 * epoch from the `rewards-epoch` message and the chain.
 *
 * - **Pool**: (platform USDC − reserve, never below 0) × share, capped. Base units (6 decimals).
 * - **Eligible**: the skill's latest version is `verified` now, it had at least one paid call in the
 *   window, and it has at least one vote. A flagged skill never.
 * - **Weight**: votes × average rating (× 100, as `ReceiptVotes.averageRatingX100`) × paid calls.
 * - **Share**: pool × weight / total weight, rounded down. The skills whose creator is one of our
 *   accounts (or has no account, or cannot hold Circle USDC) keep their share in the pool: shown as
 *   excluded, never paid, and never handed to the others.
 * - **Remainder**: pool − what is paid. It stays in the platform account.
 */
import { isEntityId } from "@am/sdk";

/** Rule v1 (skills only), kept to read and recompute the epochs written under it. */
export const REWARDS_RULE_V1 = "v1";
export const BPS = 10_000;

export type SkillStatusName = "none" | "pending" | "verified" | "flagged" | "rejected" | "revoked";

/** Why a skill is not paid this epoch (the order of the checks is the order of this list). */
export const EXCLUSION_REASONS = ["flagged", "not-verified", "no-paid-call", "no-vote", "ours", "no-creator-account", "usdc-not-receivable"] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/** What an epoch knows of one skill (all read from Hedera). */
export type SkillFacts = {
  id: string;
  /** Its latest version on `SkillRegistry` (`latest(id)`). */
  version: string;
  status: SkillStatusName;
  /** `SkillRegistry.creatorOf(keyOf(id))`, lowercase. */
  creator: string;
  /** The creator's `0.0.x` (mirror node), null when the address has no account. */
  creatorAccount: string | null;
  /** True when the creator's account can receive Circle USDC (associated, or automatic associations left). */
  creatorCanReceive: boolean;
  /** `ReceiptVotes` tallies (summed over the deployment chain). */
  votes: bigint;
  /** Weighted average rating × 100 (100 to 500 when there is a vote; 0 without). */
  averageRatingX100: bigint;
  /** Settled paid calls of the skill's machines in the window, its creator's own payments left out. */
  paidCalls: number;
};

export type PoolSettings = {
  /** Base units kept in the platform account before any pool. */
  reserve: bigint;
  /** Share of the rest that goes to the pool, in basis points (5000 = 0.5). */
  shareBps: number;
  /** Most the pool can be, base units. */
  cap: bigint;
};

export type EpochInput = {
  /** The platform account's Circle USDC, base units. */
  platformBalance: bigint;
  settings: PoolSettings;
  skills: readonly SkillFacts[];
  /** Our own accounts (`0.0.x` → its role: `team`, `platform`…): never paid. */
  ours: ReadonlyMap<string, string>;
};

export type SkillLine = SkillFacts & {
  weight: bigint;
  /** Its share of the pool (computed for every weighted skill, also for an excluded one). */
  share: bigint;
  /** The account that is paid `share`; null when nothing is paid to it. */
  recipient: string | null;
  excluded: ExclusionReason | null;
  /** For `ours`: the role of the account in our list. */
  note: string | null;
};

export type Payout = { account: string; amount: bigint };

export type EpochPlan = {
  pool: { balance: bigint; reserve: bigint; shareBps: number; cap: bigint; amount: bigint; paid: bigint; remainder: bigint };
  skills: SkillLine[];
  /** One line per recipient account (its skills summed), accounts in ascending order; never a zero amount. */
  payouts: Payout[];
};

export class RewardsRuleError extends Error {
  override name = "RewardsRuleError";
}

/** `REWARDS_POOL_SHARE` ("0.5") as basis points; 0 to 1, at most 4 decimals. */
export function parseShareBps(text: string): number {
  const t = text.trim();
  const m = /^(0|1)(?:\.(\d{1,4}))?$/.exec(t) ?? /^()\.(\d{1,4})$/.exec(t);
  if (!m) throw new RewardsRuleError("REWARDS_POOL_SHARE must be a number from 0 to 1 with at most 4 decimals (0.5)");
  const whole = m[1] === "1" ? BPS : 0;
  const frac = Number((m[2] ?? "").padEnd(4, "0") || "0");
  const bps = whole + frac;
  if (bps > BPS) throw new RewardsRuleError("REWARDS_POOL_SHARE must be at most 1");
  return bps;
}

/** The pool of an epoch: (balance − reserve)⁺ × share, capped. */
export function poolAmount(balance: bigint, settings: PoolSettings): bigint {
  if (balance < 0n || settings.reserve < 0n || settings.cap < 0n) throw new RewardsRuleError("negative amount");
  if (!Number.isInteger(settings.shareBps) || settings.shareBps < 0 || settings.shareBps > BPS) throw new RewardsRuleError("share out of range");
  const available = balance > settings.reserve ? balance - settings.reserve : 0n;
  const amount = (available * BigInt(settings.shareBps)) / BigInt(BPS);
  return amount < settings.cap ? amount : settings.cap;
}

/** Why a skill gets no weight (null: it is weighted). */
function weightExclusion(s: SkillFacts): ExclusionReason | null {
  if (s.status === "flagged") return "flagged";
  if (s.status !== "verified") return "not-verified";
  if (s.paidCalls <= 0) return "no-paid-call";
  if (s.votes <= 0n || s.averageRatingX100 <= 0n) return "no-vote";
  return null;
}

/** Rule v1: the plan of one epoch (pure, deterministic: same input, same plan). */
export function planEpoch(input: EpochInput): EpochPlan {
  const amount = poolAmount(input.platformBalance, input.settings);
  const skills = planSkills(amount, input.skills, input.ours);
  const payouts = sumPayouts(skills);
  const paid = payouts.reduce((sum, p) => sum + p.amount, 0n);
  if (paid > amount) throw new RewardsRuleError("internal: paid more than the pool");
  return {
    pool: { balance: input.platformBalance, reserve: input.settings.reserve, shareBps: input.settings.shareBps, cap: input.settings.cap, amount, paid, remainder: amount - paid },
    skills,
    payouts,
  };
}

/** Rule v1's skill lines for a given amount (rule v2 gives it the skills' part of the pool). */
export function planSkills(amount: bigint, skills: readonly SkillFacts[], ours: ReadonlyMap<string, string>): SkillLine[] {
  const ids = new Set<string>();
  for (const s of skills) {
    if (ids.has(s.id)) throw new RewardsRuleError(`skill ${s.id} listed twice`);
    ids.add(s.id);
    if (!Number.isInteger(s.paidCalls) || s.paidCalls < 0) throw new RewardsRuleError(`skill ${s.id}: bad paid call count`);
    if (s.votes < 0n || s.averageRatingX100 < 0n) throw new RewardsRuleError(`skill ${s.id}: bad tally`);
    if (s.creatorAccount !== null && !isEntityId(s.creatorAccount)) throw new RewardsRuleError(`skill ${s.id}: bad creator account`);
  }
  // sorted by id: the plan (and the message) never depends on the order of the reads
  const sorted = [...skills].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const weighted = sorted.map((s) => {
    const excluded = weightExclusion(s);
    const weight = excluded === null ? s.votes * s.averageRatingX100 * BigInt(s.paidCalls) : 0n;
    return { s, excluded, weight };
  });
  const total = weighted.reduce((sum, w) => sum + w.weight, 0n);
  return weighted.map(({ s, excluded, weight }) => {
    const share = total > 0n && weight > 0n ? (amount * weight) / total : 0n;
    const payee = excluded === null ? payeeExclusion(s.creatorAccount, s.creatorCanReceive, ours) : { reason: excluded, note: null };
    return { ...s, weight, share, recipient: payee.reason === null && share > 0n ? s.creatorAccount : null, excluded: payee.reason, note: payee.note };
  });
}

/**
 * Why a weighted line's creator is not paid (null reason: paid). The order is the documented one:
 * one of our accounts (`note` = its role), no account, an account that cannot hold Circle USDC.
 */
export function payeeExclusion(account: string | null, canReceive: boolean, ours: ReadonlyMap<string, string>): { reason: "ours" | "no-creator-account" | "usdc-not-receivable" | null; note: string | null } {
  const ourRole = account !== null ? ours.get(account) : undefined;
  if (ourRole !== undefined) return { reason: "ours", note: ourRole };
  if (account === null) return { reason: "no-creator-account", note: null };
  if (!canReceive) return { reason: "usdc-not-receivable", note: null };
  return { reason: null, note: null };
}

/** One payout per recipient account (its lines summed), accounts in ascending order; never a zero amount. */
export function sumPayouts(lines: ReadonlyArray<{ recipient: string | null; share: bigint }>): Payout[] {
  const byAccount = new Map<string, bigint>();
  for (const l of lines) if (l.recipient !== null && l.share > 0n) byAccount.set(l.recipient, (byAccount.get(l.recipient) ?? 0n) + l.share);
  return [...byAccount.entries()].map(([account, value]) => ({ account, amount: value })).sort((a, b) => compareEntityIds(a.account, b.account));
}

/** Orders `0.0.x` ids by their numbers. */
export function compareEntityIds(a: string, b: string): number {
  const pa = a.split(".").map(BigInt);
  const pb = b.split(".").map(BigInt);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0n;
    const y = pb[i] ?? 0n;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
