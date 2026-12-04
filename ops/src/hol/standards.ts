/**
 * The HOL standards our listings follow, without Hashgraph Online's SDK as a dependency.
 *
 * The formats are those of `@hashgraphonline/standards-sdk` 0.1.192 (the version we read; the
 * `@hol-org/standards-sdk` 0.1.192 re-export is not installable: its published package.json
 * depends on `workspace:*`). The SDK itself is not installed: it pulls about 660 packages and
 * would change how `ws`'s optional peers resolve in every importer, enclave images included.
 * We vendored only the two pieces we use (`vendor/`, Apache-2.0, see ops/src/hol/README.md):
 *
 * - the HCS-11 AI-agent profile schema (`vendor/hcs11.ts`);
 * - the HCS-14 UAID, AID form (`vendor/hcs14.ts`).
 *
 * The read-back (step 6) reads, read-only, what any HCS-11 reader starts from: the account memo
 * on the mirror node, then the HCS-1 profile topic (its memo and its messages), bounded and
 * validated with the same schema. Nothing here gets a key or sends anything.
 */
import { HCS_MAX_MESSAGE_BYTES, createMirrorNodeClient, isEntityId, type FetchLike } from "@am/sdk";
import { z } from "zod";
import { hcs1Decode } from "./formats.ts";
import { AIAgentProfileSchema } from "./vendor/hcs11.ts";
import { createUaid, type CanonicalAgentData } from "./vendor/hcs14.ts";

/** The SDK version whose formats we follow (written in the HOL record as `sdk`). */
export const HOL_SDK = { name: "@hashgraphonline/standards-sdk", version: "0.1.192" } as const;

/** Checks a profile with the vendored HCS-11 AI-agent schema; the errors as `path: message`. */
export function validateHcs11Profile(profile: unknown): { valid: boolean; errors: string[] } {
  const result = AIAgentProfileSchema.safeParse(profile);
  if (result.success) return { valid: true, errors: [] };
  return { valid: false, errors: result.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`) };
}

/**
 * The HCS-14 UAID of a listing: `uaid:aid:<base58 sha384 of the canonical agent data>` with the
 * routing parameters of an HCS-10 agent (`uid=<inbound topic>@<account>`, `proto=hcs-10`,
 * `nativeId=hedera:testnet:<account>`, `registry=hol`). Deterministic and offline.
 */
export function computeUaid(data: CanonicalAgentData, uid: string): string {
  return createUaid(data, { uid, proto: "hcs-10", nativeId: data.nativeId, registry: data.registry });
}

/** What HOL's registry will read for an account (read-only; testnet). */
export type ProfileReader = (accountId: string) => Promise<{ ok: boolean; profile: unknown; inboundTopicId: string | null; outboundTopicId: string | null; error: string | null }>;

/** Bounds of the read-back: a profile of ours is 2 to 4 HCS-1 messages and a few KiB. */
export const PROFILE_READ_LIMITS = { maxMessages: 64, maxBytes: 64 * 1024, timeoutMs: 10_000 } as const;

const PROFILE_MEMO = /^hcs-11:hcs:\/\/1\/(0\.0\.\d+)$/;
const HCS1_MEMO = /^[0-9a-f]{64}:zstd:base64$/;
const AccountMemoSchema = z.object({ memo: z.string().max(100) });
const TopicSchema = z.object({ memo: z.string().max(100), deleted: z.boolean().nullable().optional() });

class ReadRefused extends Error {}

/**
 * HOL's reading of a profile, read-only, on the mirror node: the account memo
 * `hcs-11:hcs://1/<topic>`, the topic's HCS-1 memo, its messages (at most
 * `PROFILE_READ_LIMITS.maxMessages`, each at most 1024 bytes, none chunked), decoded and
 * decompressed (at most `maxBytes`), checked against the memo's hash, then the HCS-11 schema.
 * Never throws: anything unreadable is `ok: false` with a short reason.
 */
export function mirrorProfileReader(mirrorBaseUrl: string, fetchFn?: FetchLike): ProfileReader {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorBaseUrl, timeoutMs: PROFILE_READ_LIMITS.timeoutMs, ...(fetchFn ? { fetch: fetchFn } : {}) });
  const fail = (error: string) => ({ ok: false, profile: null, inboundTopicId: null, outboundTopicId: null, error: error.slice(0, 200) });
  return async (accountId) => {
    try {
      if (!isEntityId(accountId)) throw new ReadRefused(`not an account id: ${JSON.stringify(accountId).slice(0, 40)}`);
      const account = AccountMemoSchema.safeParse(await mirror.getJson(`/api/v1/accounts/${accountId}?transactions=false`));
      if (!account.success) throw new ReadRefused(`account ${accountId} not found on the mirror node`);
      const ref = PROFILE_MEMO.exec(account.data.memo);
      if (!ref) throw new ReadRefused(`account ${accountId} has no HCS-11 hcs://1 memo`);
      const topicId = ref[1] as string;
      const topic = TopicSchema.safeParse(await mirror.getJson(`/api/v1/topics/${topicId}`));
      if (!topic.success || topic.data.deleted === true) throw new ReadRefused(`profile topic ${topicId} not found`);
      if (!HCS1_MEMO.test(topic.data.memo)) throw new ReadRefused(`profile topic ${topicId} has no HCS-1 zstd/base64 memo`);
      const { messages, next } = await mirror.getTopicMessages(topicId, { limit: PROFILE_READ_LIMITS.maxMessages + 1, order: "asc", maxPages: 1 });
      if (messages.length === 0) throw new ReadRefused(`profile topic ${topicId} has no message yet`);
      if (messages.length > PROFILE_READ_LIMITS.maxMessages || next !== null) throw new ReadRefused(`profile topic ${topicId} has more than ${PROFILE_READ_LIMITS.maxMessages} messages`);
      const texts: string[] = [];
      for (const m of messages) {
        if (m.chunk_info && m.chunk_info.total > 1) throw new ReadRefused(`profile topic ${topicId} has a chunked message`);
        const bytes = Buffer.from(m.message, "base64");
        if (bytes.length > HCS_MAX_MESSAGE_BYTES) throw new ReadRefused(`profile topic ${topicId} has a message over ${HCS_MAX_MESSAGE_BYTES} bytes`);
        texts.push(bytes.toString("utf8"));
      }
      let file: { bytes: Buffer; mimeType: string };
      try {
        file = hcs1Decode(topic.data.memo, texts, PROFILE_READ_LIMITS.maxBytes);
      } catch {
        throw new ReadRefused(`profile topic ${topicId} does not decode as an HCS-1 file (or is over ${PROFILE_READ_LIMITS.maxBytes} bytes)`);
      }
      if (file.mimeType !== "application/json") throw new ReadRefused(`profile topic ${topicId} holds ${file.mimeType}, not JSON`);
      let json: unknown;
      try {
        json = JSON.parse(file.bytes.toString("utf8"));
      } catch {
        throw new ReadRefused(`profile topic ${topicId} is not JSON`);
      }
      const parsed = AIAgentProfileSchema.safeParse(json);
      if (!parsed.success) throw new ReadRefused(`invalid HCS-11 profile data for topic ${topicId}`);
      return { ok: true, profile: parsed.data, inboundTopicId: parsed.data.inboundTopicId ?? null, outboundTopicId: parsed.data.outboundTopicId ?? null, error: null };
    } catch (error) {
      if (error instanceof ReadRefused) return fail(error.message);
      // MirrorNodeError messages name the path and the HTTP status, never a body
      return fail(error instanceof Error && error.name === "MirrorNodeError" ? error.message : "the profile could not be read");
    }
  };
}
