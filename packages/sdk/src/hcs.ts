/**
 * Writing and reading our HCS messages.
 *
 * - Writing: a message is validated, then written as canonical JSON (UTF-8). A ledger
 *   line must fit in one chunk (1024 bytes); larger messages (a machine proof, the rules)
 *   are split by the Hedera SDK into chunks of 1024 bytes.
 * - Reading: the mirror node returns each chunk as one message, base64-encoded, with
 *   `chunk_info`. `assembleChunks` joins them back; `decodeHcsMessage` never throws.
 */
import type { z } from "zod";
import { canonicalJsonBytes } from "./canonicalJson.ts";
import { HCS_MAX_MESSAGE_BYTES } from "./constants.ts";
import { compareConsensusTimestamps } from "./ids.ts";

export class HcsMessageError extends Error {
  override name = "HcsMessageError";
}

/** Validates a message with its schema and writes it as canonical JSON bytes. */
export function encodeHcsMessage<S extends z.ZodType>(
  schema: S,
  message: z.input<S>,
  options: { singleChunk?: boolean } = {},
): Uint8Array {
  const parsed = schema.safeParse(message);
  if (!parsed.success) {
    throw new HcsMessageError(`invalid message: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const bytes = canonicalJsonBytes(parsed.data);
  if (options.singleChunk && bytes.length > HCS_MAX_MESSAGE_BYTES) {
    throw new HcsMessageError(`message is ${bytes.length} bytes; one HCS chunk holds ${HCS_MAX_MESSAGE_BYTES}`);
  }
  return bytes;
}

export type DecodeResult<T> = { ok: true; message: T } | { ok: false; reason: string };

/** Reads a message from its bytes (or base64, as the mirror node gives it). Never throws. */
export function decodeHcsMessage<S extends z.ZodType>(schema: S, input: Uint8Array | { base64: string }): DecodeResult<z.output<S>> {
  let text: string;
  try {
    const bytes = input instanceof Uint8Array ? input : base64ToBytes(input.base64);
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: "not UTF-8 text" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not JSON" };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0]?.message ?? "invalid message" };
  return { ok: true, message: parsed.data };
}

/** Standard base64 (with padding) to bytes. Portable: no Node `Buffer`, so it runs in a browser too. */
export function base64ToBytes(base64: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new HcsMessageError("not base64");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Bytes to standard base64 (with padding). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** One message as the mirror node returns it (`GET /api/v1/topics/{id}/messages`), the fields we use. */
export type RawTopicMessage = {
  consensus_timestamp: string;
  sequence_number: number;
  /** base64 */
  message: string;
  payer_account_id: string;
  chunk_info?: {
    number: number;
    total: number;
    initial_transaction_id: {
      account_id: string;
      transaction_valid_start: string;
      nonce?: number;
      scheduled?: boolean;
    };
  } | null;
};

/** A whole logical message, chunks joined. */
export type AssembledTopicMessage = {
  /** Sequence number of the first chunk: the number other messages refer to. */
  sequenceNumber: number;
  /** Sequence number of the last chunk. */
  lastSequenceNumber: number;
  /** Consensus timestamp of the last chunk: when the message became complete. */
  consensusTimestamp: string;
  payerAccountId: string;
  bytes: Uint8Array;
};

export type AssembleResult = {
  /** Complete messages, in sequence order. */
  messages: AssembledTopicMessage[];
  /**
   * Where to resume reading (`timestamp=gt:<resumeAfter>`) so that no chunk of an incomplete
   * message is skipped: just before the first chunk of the oldest incomplete message, or the
   * last timestamp seen. Messages may then come twice: dedupe by `sequenceNumber`.
   */
  resumeAfter: string | null;
  /** Chunks whose message is not complete yet. */
  incompleteChunks: number;
};

function initialTxKey(info: NonNullable<RawTopicMessage["chunk_info"]>): string {
  const t = info.initial_transaction_id;
  return `${t.account_id}@${t.transaction_valid_start}/${t.nonce ?? 0}/${t.scheduled ? 1 : 0}`;
}

/** The timestamp one nanosecond before `ts` (`seconds.nanos`). */
function justBefore(ts: string): string {
  const [s, n] = ts.split(".") as [string, string];
  const nanos = Number(n);
  if (nanos > 0) return `${s}.${String(nanos - 1).padStart(9, "0")}`;
  return `${BigInt(s) - 1n}.999999999`;
}

/** Joins chunked messages (any order in, sequence order out). Single-chunk messages pass through. */
export function assembleChunks(raw: readonly RawTopicMessage[]): AssembleResult {
  const sorted = [...raw].sort((a, b) => a.sequence_number - b.sequence_number);
  const groups = new Map<string, RawTopicMessage[]>();
  const complete: AssembledTopicMessage[] = [];
  for (const m of sorted) {
    const info = m.chunk_info;
    if (!info || info.total <= 1) {
      complete.push({
        sequenceNumber: m.sequence_number,
        lastSequenceNumber: m.sequence_number,
        consensusTimestamp: m.consensus_timestamp,
        payerAccountId: m.payer_account_id,
        bytes: base64ToBytes(m.message),
      });
      continue;
    }
    const key = initialTxKey(info);
    const group = groups.get(key) ?? [];
    if (!group.some((c) => c.chunk_info?.number === info.number)) group.push(m);
    groups.set(key, group);
  }
  let incompleteChunks = 0;
  let oldestIncomplete: string | null = null;
  for (const group of groups.values()) {
    const total = group[0]!.chunk_info!.total;
    if (group.length < total) {
      incompleteChunks += group.length;
      for (const c of group) {
        if (oldestIncomplete === null || compareConsensusTimestamps(c.consensus_timestamp, oldestIncomplete) < 0) {
          oldestIncomplete = c.consensus_timestamp;
        }
      }
      continue;
    }
    const chunks = [...group].sort((a, b) => a.chunk_info!.number - b.chunk_info!.number);
    const parts = chunks.map((c) => base64ToBytes(c.message));
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
      bytes.set(p, offset);
      offset += p.length;
    }
    const bySequence = [...group].sort((a, b) => a.sequence_number - b.sequence_number);
    complete.push({
      sequenceNumber: bySequence[0]!.sequence_number,
      lastSequenceNumber: bySequence[bySequence.length - 1]!.sequence_number,
      consensusTimestamp: bySequence[bySequence.length - 1]!.consensus_timestamp,
      payerAccountId: chunks[0]!.payer_account_id,
      bytes,
    });
  }
  complete.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  const last = sorted.length > 0 ? sorted[sorted.length - 1]!.consensus_timestamp : null;
  return {
    messages: complete,
    resumeAfter: oldestIncomplete !== null ? justBefore(oldestIncomplete) : last,
    incompleteChunks,
  };
}
