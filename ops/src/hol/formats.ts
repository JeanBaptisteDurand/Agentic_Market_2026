/**
 * The Hashgraph Online (HOL) formats our directory listings use, as the standards define them
 * (sources and dates: ops/src/hol/README.md):
 *
 * - HCS-10 (agent communication): an agent is a Hedera account whose memo points to its HCS-11
 *   profile, with an inbound topic (`hcs-10:0:{ttl}:0:{accountId}`, connection requests) and an
 *   outbound topic (`hcs-10:0:{ttl}:1`, its public record); it joins a registry topic with a
 *   `register` message;
 * - HCS-11 (profiles): the account memo is `hcs-11:hcs://1/<profile topic>`;
 * - HCS-1 (files): the profile JSON is stored on its own topic (memo `<sha256>:zstd:base64`, a
 *   submit key, no admin key), compressed with zstd, base64, in chunks `{"o": n, "c": "…"}` of at
 *   most 1024 bytes, the first one starting with `data:<mime>;base64,`.
 *
 * Pure functions only: nothing here signs or sends.
 */
import { createHash } from "node:crypto";
import * as zlib from "node:zlib";
import { HCS_MAX_MESSAGE_BYTES } from "@am/sdk";

/** Cache time-to-live written in our HCS-10 topic memos (the standard's examples use 60 s). */
export const HCS10_TTL_SECONDS = 60;

export function inboundTopicMemo(accountId: string): string {
  return `hcs-10:0:${HCS10_TTL_SECONDS}:0:${accountId}`;
}

export function outboundTopicMemo(): string {
  return `hcs-10:0:${HCS10_TTL_SECONDS}:1`;
}

/** The HCS-11 account memo of a profile stored with HCS-1 on `profileTopicId`. */
export function profileAccountMemo(profileTopicId: string): string {
  return `hcs-11:hcs://1/${profileTopicId}`;
}

/** The HCS-10 `register` operation (what the registry topic receives for an account). */
export type Hcs10RegisterMessage = { p: "hcs-10"; op: "register"; account_id: string; m?: string };

export function isRegisterMessageFor(value: unknown, accountId: string): value is Hcs10RegisterMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v["p"] === "hcs-10" && v["op"] === "register" && v["account_id"] === accountId;
}

/** The HCS-1 encoding of one file: the topic memo and the messages, in order. */
export type Hcs1File = {
  /** `<sha256 of the file>:zstd:base64`. */
  memo: string;
  sha256: string;
  mimeType: string;
  /** The JSON text of each chunk message, each at most `HCS_MAX_MESSAGE_BYTES` bytes. */
  messages: string[];
};

/** Characters of the data string per chunk: the message `{"o":nnn,"c":"…"}` stays under 1024 bytes. */
export const HCS1_CHUNK_CHARS = 1000;

function zstd(): { compress(b: Uint8Array): Buffer; decompress(b: Uint8Array, maxBytes?: number): Buffer } {
  const z = zlib as unknown as { zstdCompressSync?: (b: Uint8Array, o?: unknown) => Buffer; zstdDecompressSync?: (b: Uint8Array, o?: unknown) => Buffer; constants: Record<string, number> };
  if (typeof z.zstdCompressSync !== "function" || typeof z.zstdDecompressSync !== "function") throw new Error("this Node has no zstd (Node 22.15 or later is needed for HCS-1)");
  const level = z.constants["ZSTD_c_compressionLevel"];
  return {
    compress: (b) => (z.zstdCompressSync as (b: Uint8Array, o?: unknown) => Buffer)(b, level === undefined ? undefined : { params: { [level]: 10 } }),
    // maxOutputLength: past it, zlib throws (a bounded read never inflates more than asked)
    decompress: (b, maxBytes) => (z.zstdDecompressSync as (b: Uint8Array, o?: unknown) => Buffer)(b, maxBytes === undefined ? undefined : { maxOutputLength: maxBytes }),
  };
}

export function hcs1Encode(file: Uint8Array, mimeType: string): Hcs1File {
  if (!/^[a-z]+\/[a-z0-9.+-]+$/.test(mimeType)) throw new Error("bad mime type");
  const sha256 = createHash("sha256").update(file).digest("hex");
  const data = `data:${mimeType};base64,${zstd().compress(file).toString("base64")}`;
  const messages: string[] = [];
  for (let o = 0, at = 0; at < data.length; o++, at += HCS1_CHUNK_CHARS) {
    const message = JSON.stringify({ o, c: data.slice(at, at + HCS1_CHUNK_CHARS) });
    if (Buffer.byteLength(message) > HCS_MAX_MESSAGE_BYTES) throw new Error("an HCS-1 chunk is over 1024 bytes");
    messages.push(message);
  }
  return { memo: `${sha256}:zstd:base64`, sha256, mimeType, messages };
}

/**
 * Reads an HCS-1 file back (what a viewer does): sort by `o`, join, strip the data prefix, decode,
 * decompress, and check the hash against the memo. Used by the tests and by the read-back
 * (`standards.ts`), which bounds the decompressed size with `maxBytes`.
 */
export function hcs1Decode(memo: string, messages: readonly string[], maxBytes?: number): { bytes: Buffer; mimeType: string } {
  const memoMatch = /^([0-9a-f]{64}):zstd:base64$/.exec(memo);
  if (!memoMatch) throw new Error("not an HCS-1 zstd/base64 memo");
  const chunks = messages.map((m) => JSON.parse(m) as { o: number; c: string }).sort((a, b) => a.o - b.o);
  const joined = chunks.map((c) => c.c).join("");
  const prefix = /^data:([a-z]+\/[a-z0-9.+-]+);base64,/.exec(joined);
  if (!prefix) throw new Error("the first HCS-1 chunk has no data prefix");
  const bytes = zstd().decompress(Buffer.from(joined.slice(prefix[0].length), "base64"), maxBytes);
  if (createHash("sha256").update(bytes).digest("hex") !== memoMatch[1]) throw new Error("the HCS-1 file does not match its memo's hash");
  return { bytes, mimeType: prefix[1] as string };
}
