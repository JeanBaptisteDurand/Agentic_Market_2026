/**
 * One HOL listing, step by step (HCS-10 "Implementation Workflow", steps 1 and 2):
 *
 * 1. `account`: a listing account with the HOL key (HCS-15 petal of the HOL account), a few HBAR;
 * 2. `outbound`: its outbound topic (`hcs-10:0:60:1`; admin and submit key: the HOL key);
 * 3. `inbound`: its inbound topic (`hcs-10:0:60:0:<account>`; submit key: the HOL key, so nobody
 *    sends connection requests that no one would answer);
 * 4. `profile`: its HCS-11 profile (with its HCS-14 UAID), checked with the HCS-11 schema, stored
 *    with HCS-1 on a new topic (no admin key); kept when the same bytes are already there;
 * 5. `memo`: the account memo `hcs-11:hcs://1/<profile topic>`;
 * 6. `resolve`: the profile is read back on the mirror node (account memo, HCS-1 topic), as an
 *    HCS-11 reader does, and checked with the same schema;
 * 7. `register`: the guarded registry's transaction, checked (and the registry topic's custom
 *    fees when the transaction sets no limit), recorded, then signed and executed; then its
 *    confirmation. The request is recorded BEFORE the transaction is executed: a run that stops
 *    after the submission (a receipt timeout, a network error) only confirms it next time, and
 *    never sends a second register message.
 *
 * Each step is recorded as soon as it is done (`record.ts`); a step already recorded is skipped.
 */
import { hashscanTransactionUrl } from "@am/sdk";
import { OpsError } from "../env.ts";
import { hcs1Encode, inboundTopicMemo, outboundTopicMemo, profileAccountMemo, type Hcs1File } from "./formats.ts";
import type { HolChain } from "./hedera.ts";
import { buildProfile, canonicalAgentData, type Listing, type ListingIds } from "./profiles.ts";
import type { HolListingRecord } from "./record.ts";
import { MAX_REGISTRY_CUSTOM_FEE_HBAR, inspectRegistryTransaction, topicFeesRefusal, type HolRegistry, type TopicFeeReader } from "./registry.ts";
import { computeUaid, validateHcs11Profile, type ProfileReader } from "./standards.ts";

/** HBAR each listing account starts with: the registry's message fee is paid from it (and nothing else can be). */
export const LISTING_INITIAL_HBAR = 3;

export type HolContext = {
  /** The HOL account (base account of the petals), or a placeholder in a dry run without settings. */
  holAccount: string;
  /** Its public key (compressed secp256k1, hex), or a placeholder. */
  holPublicKey: string;
  enclaveRegistry: string;
  registryUrl: string;
};

export const PLACEHOLDER = {
  account: "<new listing account>",
  inbound: "<new inbound topic>",
  outbound: "<new outbound topic>",
  uaid: "<uaid: computed once the account and its inbound topic exist>",
} as const;

export type PreparedProfile = { profile: Record<string, unknown>; bytes: Buffer; hcs1: Hcs1File };

export class ProfileInvalid extends OpsError {
  override name = "ProfileInvalid";
}

/** The ids we know now (placeholders for the ones not created yet). */
export async function listingIds(listing: Listing, rec: HolListingRecord, ctx: HolContext): Promise<ListingIds> {
  const account = rec.account ?? PLACEHOLDER.account;
  const inbound = rec.inboundTopicId ?? PLACEHOLDER.inbound;
  const uaid = rec.account && rec.inboundTopicId ? (rec.uaid ?? computeUaid(canonicalAgentData(listing, rec.account), `${rec.inboundTopicId}@${rec.account}`)) : PLACEHOLDER.uaid;
  return { account, inboundTopicId: inbound, outboundTopicId: rec.outboundTopicId ?? PLACEHOLDER.outbound, baseAccount: ctx.holAccount, uaid };
}

/** The exact profile bytes and their HCS-1 messages; refused when the HCS-11 schema refuses it. */
export async function prepareProfile(listing: Listing, ids: ListingIds, ctx: HolContext): Promise<PreparedProfile> {
  const profile = buildProfile(listing, ids, ctx.enclaveRegistry);
  const check = validateHcs11Profile(profile);
  if (!check.valid) throw new ProfileInvalid(`${listing.key}: the HCS-11 schema refuses the profile: ${check.errors.slice(0, 3).join("; ")}`);
  const bytes = Buffer.from(JSON.stringify(profile), "utf8");
  return { profile, bytes, hcs1: hcs1Encode(bytes, "application/json") };
}

/** What a run would do for one listing, exactly (dry run). */
export async function describeListing(listing: Listing, rec: HolListingRecord, ctx: HolContext): Promise<string[]> {
  const ids = await listingIds(listing, rec, ctx);
  const prepared = await prepareProfile(listing, ids, ctx);
  const keep = (done: unknown) => (done ? "keep" : "create");
  const sameProfile = rec.profileTopicId !== undefined && rec.profileSha256 === prepared.hcs1.sha256;
  const lines = [
    `listing ${listing.key}`,
    `  1. account   ${keep(rec.account)}${rec.account ? ` ${rec.account}` : `: AccountCreate, key = the HOL key ${ctx.holPublicKey} (no EVM alias), ${LISTING_INITIAL_HBAR} HBAR, paid by ${ctx.holAccount}`}`,
    `  2. outbound  ${keep(rec.outboundTopicId)}${rec.outboundTopicId ? ` ${rec.outboundTopicId}` : `: TopicCreate memo "${outboundTopicMemo()}", admin and submit key = the HOL key`}`,
    `  3. inbound   ${keep(rec.inboundTopicId)}${rec.inboundTopicId ? ` ${rec.inboundTopicId}` : `: TopicCreate memo "${inboundTopicMemo(ids.account)}", admin and submit key = the HOL key`}`,
    `  4. profile   ${sameProfile ? `keep ${rec.profileTopicId}` : `create: TopicCreate memo "${prepared.hcs1.memo}", submit key = the HOL key, no admin key; ${prepared.hcs1.messages.length} HCS-1 message(s) below`}`,
    `  5. memo      ${sameProfile && rec.memoProfileTopicId === rec.profileTopicId ? "keep" : `AccountUpdate ${ids.account} memo "${profileAccountMemo(sameProfile ? (rec.profileTopicId as string) : "<new profile topic>")}"`}`,
    `  6. resolve   read the profile back on the mirror node (account memo, then the HCS-1 topic; read-only), checked with the HCS-11 schema`,
    `  7. register  ${rec.registered ? "keep (registered)" : rec.registryRequestId ? `confirm the request already sent (${rec.registryRequestId}); never a second one` : `POST ${ctx.registryUrl}/api/request-register {"accountId":"${ids.account}"}, then sign only a one-chunk topic message paid by ${ids.account} carrying {"p":"hcs-10","op":"register","account_id":"${ids.account}"}, custom fee at most ${MAX_REGISTRY_CUSTOM_FEE_HBAR} HBAR, never in a token`}`,
    `  HCS-14 UAID: ${ids.uaid}`,
    "  HCS-11 profile (checked with the HCS-11 AI-agent schema of standards-sdk 0.1.192, vendored):",
    ...JSON.stringify(prepared.profile, null, 2).split("\n").map((l) => `    ${l}`),
  ];
  if (!sameProfile) {
    lines.push("  HCS-1 messages:");
    for (const m of prepared.hcs1.messages) lines.push(`    ${m}`);
  }
  return lines;
}

export type HolDeps = {
  chain: HolChain;
  registry: HolRegistry;
  readProfile: ProfileReader;
  /** The registry topic's custom fees (mirror node), read when the registry's transaction sets no limit. */
  topicFees: TopicFeeReader;
  /** Writes a patch of this listing's record and returns the merged record. */
  record(patch: HolListingRecord): HolListingRecord;
  onStep(text: string): void;
  sleep?: (ms: number) => Promise<void>;
  attempts?: { resolve?: number; confirm?: number; delayMs?: number };
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs the missing steps of one listing. Returns the record; throws an `OpsError` on a refusal. */
export async function runListing(listing: Listing, start: HolListingRecord, ctx: HolContext, deps: HolDeps): Promise<HolListingRecord> {
  const sleep = deps.sleep ?? wait;
  const delay = deps.attempts?.delayMs ?? 6000;
  let rec = start;
  const say = (text: string) => deps.onStep(`  ${listing.key}: ${text}`);

  if (!rec.account) {
    const a = await deps.chain.createAccount({ publicKey: ctx.holPublicKey, initialHbar: LISTING_INITIAL_HBAR });
    rec = deps.record({ account: a.accountId, accountTx: a.txId });
    say(`account ${a.accountId} (${hashscanTransactionUrl(a.txId)})`);
  }
  const account = rec.account as string;
  if (!rec.outboundTopicId) {
    const t = await deps.chain.createTopic({ memo: outboundTopicMemo(), adminKey: ctx.holPublicKey, submitKey: ctx.holPublicKey });
    rec = deps.record({ outboundTopicId: t.topicId });
    say(`outbound topic ${t.topicId}`);
  }
  if (!rec.inboundTopicId) {
    const t = await deps.chain.createTopic({ memo: inboundTopicMemo(account), adminKey: ctx.holPublicKey, submitKey: ctx.holPublicKey });
    rec = deps.record({ inboundTopicId: t.topicId });
    say(`inbound topic ${t.topicId}`);
  }
  if (!rec.uaid) {
    rec = deps.record({ uaid: computeUaid(canonicalAgentData(listing, account), `${rec.inboundTopicId}@${account}`) });
    say(`HCS-14 UAID ${rec.uaid}`);
  }
  const prepared = await prepareProfile(listing, await listingIds(listing, rec, ctx), ctx);
  if (rec.profileTopicId === undefined || rec.profileSha256 !== prepared.hcs1.sha256) {
    const t = await deps.chain.createTopic({ memo: prepared.hcs1.memo, adminKey: null, submitKey: ctx.holPublicKey });
    await deps.chain.submitMessages(t.topicId, prepared.hcs1.messages);
    rec = deps.record({ profileTopicId: t.topicId, profileSha256: prepared.hcs1.sha256 });
    say(`HCS-11 profile stored with HCS-1 on ${t.topicId} (${prepared.hcs1.messages.length} message(s))`);
  }
  if (rec.memoProfileTopicId !== rec.profileTopicId) {
    const m = await deps.chain.setAccountMemo(account, profileAccountMemo(rec.profileTopicId as string));
    rec = deps.record({ memoProfileTopicId: rec.profileTopicId as string, memoTx: m.txId });
    say(`account memo ${profileAccountMemo(rec.profileTopicId as string)}`);
  }

  // 6. read back as an HCS-11 reader does (the mirror node may lag a few seconds)
  let read = await deps.readProfile(account);
  for (let i = 1; i < (deps.attempts?.resolve ?? 10) && !(read.ok && read.inboundTopicId === rec.inboundTopicId); i++) {
    await sleep(delay);
    read = await deps.readProfile(account);
  }
  if (!(read.ok && read.inboundTopicId === rec.inboundTopicId && read.outboundTopicId === rec.outboundTopicId)) {
    throw new OpsError(`${listing.key}: the profile cannot be read back yet (${read.error ?? "other topics"}); run again later: every step done is recorded`);
  }
  say("the profile reads back on the mirror node, with its inbound and outbound topics");

  if (!rec.registered) {
    // a request already sent is only confirmed again: never a second register message
    if (!rec.registryRequestId) {
      const asked = await deps.registry.request(account);
      if (asked.transaction !== null) {
        const bytes = Buffer.from(asked.transaction, "base64");
        const check = inspectRegistryTransaction(bytes, account);
        if (!check.ok) throw new OpsError(`${listing.key}: ${check.reason}`);
        if (check.customFeeCapHbar === null) {
          const refusal = topicFeesRefusal(await deps.topicFees(check.topicId), check.topicId);
          if (refusal !== null) throw new OpsError(`${listing.key}: ${refusal}`);
        }
        say(`registry transaction checked: a register message for ${account} on topic ${check.topicId}, one chunk paid by ${account}, network fee at most ${check.maxFeeHbar}, custom fee ${check.customFeeCapHbar === null ? "checked on the topic" : `at most ${check.customFeeCapHbar}`}`);
        // recorded first: if the execution throws after the submission, the next run only confirms
        rec = deps.record({ registryRequestId: asked.transactionId, registryTopicId: check.topicId, registrationTx: check.txId });
        const done = await deps.chain.executeInspected(bytes);
        say(`registration sent (${hashscanTransactionUrl(done.txId)})`);
      } else {
        rec = deps.record({ registryRequestId: asked.transactionId, registryTopicId: null });
      }
    }
    const requestId = rec.registryRequestId as string;
    let status = await deps.registry.confirm(requestId);
    for (let i = 1; i < (deps.attempts?.confirm ?? 30) && status === "pending"; i++) {
      await sleep(delay / 3);
      status = await deps.registry.confirm(requestId);
    }
    if (status !== "success") {
      const sent = rec.registrationTx ? ` Our transaction: ${hashscanTransactionUrl(rec.registrationTx)}; if it never reached consensus (it expires two minutes after its start), remove registryRequestId and registrationTx from this listing in the HOL record to ask the registry again.` : "";
      throw new OpsError(`${listing.key}: the registry did not confirm the registration (${status}); run again later.${sent}`);
    }
    rec = deps.record({ registered: true });
    say("registered in HOL's HCS-10 registry");
  }
  return rec;
}
