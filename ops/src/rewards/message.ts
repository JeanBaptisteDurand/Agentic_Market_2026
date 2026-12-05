/**
 * The `rewards-epoch` message (docs/contracts/hcs-messages.md, `skills` topic): one per epoch,
 * written by the platform after the payout transfer (or with no transfer when nothing is paid). It
 * holds every input of rule v1 and every share, so anyone can recompute the epoch from it and the
 * chain. Canonical JSON (sorted keys, no spaces), several HCS chunks when long.
 *
 * The `skills` topic is the HCS-2 directory: HCS-2 readers ignore a message without `p`/`op`, and
 * the indexer's directory reads `SkillsTopicMessageSchema` only, so this message changes neither.
 *
 * Also here: the epoch number and the window from the previous messages, and the payout memo.
 */
import { BRAND, canonicalJsonBytes, compareConsensusTimestamps, decodeHcsMessage, isConsensusTimestamp, isDashTransactionId, isEntityId } from "@am/sdk";
import { z } from "zod";
import { EXCLUSION_REASONS, REWARDS_RULE, type EpochPlan } from "./epoch.ts";

const Uint = z.string().regex(/^(0|[1-9]\d{0,29})$/, "base units, a decimal integer string");
const Timestamp = z.string().refine(isConsensusTimestamp, "a consensus timestamp (seconds.nanos)");
const EntityId = z.string().refine(isEntityId, "a 0.0.x id");

export const RewardsSkillLineSchema = z
  .object({
    id: z.string().min(1).max(64),
    version: z.string().max(32),
    status: z.enum(["none", "pending", "verified", "flagged", "rejected", "revoked"]),
    creator: z.string().regex(/^0x[0-9a-f]{40}$/),
    creatorAccount: EntityId.nullable(),
    votes: Uint,
    averageRatingX100: Uint,
    paidCalls: z.number().int().nonnegative(),
    weight: Uint,
    share: Uint,
    recipient: EntityId.nullable(),
    excluded: z.enum(EXCLUSION_REASONS).nullable(),
  })
  .strict();

export const RewardsEpochMessageSchema = z
  .object({
    v: z.literal(1),
    type: z.literal("rewards-epoch"),
    epoch: z.number().int().positive(),
    rule: z.literal(REWARDS_RULE),
    from: Timestamp,
    to: Timestamp,
    token: EntityId,
    platform: EntityId,
    pool: z
      .object({ balance: Uint, reserve: Uint, shareBps: z.number().int().min(0).max(10_000), cap: Uint, amount: Uint, paid: Uint, remainder: Uint })
      .strict(),
    skills: z.array(RewardsSkillLineSchema),
    payouts: z.array(z.object({ account: EntityId, amount: Uint }).strict()),
    transferTxId: z.string().refine(isDashTransactionId, "a transaction id (0.0.x-seconds-nanos)").nullable(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (compareConsensusTimestamps(m.from, m.to) >= 0) ctx.addIssue({ code: "custom", message: "from must be before to" });
    const paid = m.payouts.reduce((s, p) => s + BigInt(p.amount), 0n);
    if (paid !== BigInt(m.pool.paid)) ctx.addIssue({ code: "custom", message: "pool.paid is not the sum of the payouts" });
    if (BigInt(m.pool.paid) + BigInt(m.pool.remainder) !== BigInt(m.pool.amount)) ctx.addIssue({ code: "custom", message: "paid + remainder is not the pool" });
    if ((m.payouts.length === 0) !== (m.transferTxId === null)) ctx.addIssue({ code: "custom", message: "a transfer id exactly when something is paid" });
  });

export type RewardsEpochMessage = z.output<typeof RewardsEpochMessageSchema>;

export type EpochWindow = { epoch: number; from: string; to: string };

type MessageInput = { window: EpochWindow; plan: EpochPlan; token: string; platform: string };

/** The message before the transfer (not validated): what a dry run shows, `transferTxId` still unknown. */
export function rewardsEpochDraft(input: MessageInput, transferTxId: string | null): Record<string, unknown> {
  const { plan, window } = input;
  return {
    v: 1,
    type: "rewards-epoch",
    epoch: window.epoch,
    rule: REWARDS_RULE,
    from: window.from,
    to: window.to,
    token: input.token,
    platform: input.platform,
    pool: {
      balance: plan.pool.balance.toString(),
      reserve: plan.pool.reserve.toString(),
      shareBps: plan.pool.shareBps,
      cap: plan.pool.cap.toString(),
      amount: plan.pool.amount.toString(),
      paid: plan.pool.paid.toString(),
      remainder: plan.pool.remainder.toString(),
    },
    skills: plan.skills.map((s) => ({
      id: s.id,
      version: s.version,
      status: s.status,
      creator: s.creator.toLowerCase(),
      creatorAccount: s.creatorAccount,
      votes: s.votes.toString(),
      averageRatingX100: s.averageRatingX100.toString(),
      paidCalls: s.paidCalls,
      weight: s.weight.toString(),
      share: s.share.toString(),
      recipient: s.recipient,
      excluded: s.excluded,
    })),
    payouts: plan.payouts.map((p) => ({ account: p.account, amount: p.amount.toString() })),
    transferTxId,
  };
}

/** The message of an epoch, from its plan and the transfer's id (null when nothing is paid); validated. */
export function rewardsEpochMessage(input: MessageInput & { transferTxId: string | null }): RewardsEpochMessage {
  return RewardsEpochMessageSchema.parse(rewardsEpochDraft(input, input.transferTxId));
}

/** The exact bytes written on HCS (canonical JSON, checked against the schema first). */
export function encodeRewardsEpoch(message: RewardsEpochMessage): Uint8Array {
  return canonicalJsonBytes(RewardsEpochMessageSchema.parse(message));
}

/** A topic message as read from the mirror node (chunks joined). */
export type TopicMessage = { sequenceNumber: number; consensusTimestamp: string; payerAccountId: string; bytes: Uint8Array };

export type PreviousEpoch = { sequenceNumber: number; consensusTimestamp: string; message: RewardsEpochMessage };

/** The `rewards-epoch` messages of the topic written by the platform account, in topic order; any other message is skipped. */
export function previousEpochs(messages: readonly TopicMessage[], platform: string): PreviousEpoch[] {
  const out: PreviousEpoch[] = [];
  for (const m of [...messages].sort((a, b) => a.sequenceNumber - b.sequenceNumber)) {
    if (m.payerAccountId !== platform) continue;
    const d = decodeHcsMessage(RewardsEpochMessageSchema, m.bytes);
    if (d.ok) out.push({ sequenceNumber: m.sequenceNumber, consensusTimestamp: m.consensusTimestamp, message: d.message });
  }
  return out;
}

export class EpochWindowError extends Error {
  override name = "EpochWindowError";
}

/**
 * The next epoch: number = 1 + the highest number found, window from the latest `to` found (the
 * first message of the topic, the market's opening, for epoch 1) to `now`. Refused when the window
 * is empty, i.e. when an epoch already covers it.
 */
export function nextWindow(input: { messages: readonly TopicMessage[]; platform: string; now: string }): EpochWindow & { previous: PreviousEpoch | null } {
  if (!isConsensusTimestamp(input.now)) throw new EpochWindowError("now is not a consensus timestamp");
  const epochs = previousEpochs(input.messages, input.platform);
  let last: PreviousEpoch | null = null;
  let highest = 0;
  for (const e of epochs) {
    highest = Math.max(highest, e.message.epoch);
    if (last === null || compareConsensusTimestamps(e.message.to, last.message.to) > 0) last = e;
  }
  let from: string;
  if (last !== null) from = last.message.to;
  else {
    const first = [...input.messages].sort((a, b) => a.sequenceNumber - b.sequenceNumber)[0];
    if (!first) throw new EpochWindowError("the skills topic has no message yet: no skill was ever listed, nothing to reward");
    from = first.consensusTimestamp;
  }
  if (compareConsensusTimestamps(from, input.now) >= 0) {
    throw new EpochWindowError(`epoch ${highest} already covers this window (up to ${from}): refused, a window is paid once`);
  }
  return { epoch: highest + 1, from, to: input.now, previous: last };
}

/** The memo of the payout transfer (100 bytes at most): it names the epoch and its window start, so a paid window can be found on the mirror node. */
export function payoutMemo(window: Pick<EpochWindow, "epoch" | "from">): string {
  return `${BRAND.name} rewards-epoch ${window.epoch} from ${window.from}`;
}
