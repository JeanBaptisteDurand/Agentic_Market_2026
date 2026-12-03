import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { LedgerLineMessageSchema, MachinesTopicMessageSchema, OrderMessageSchema } from "../src/contracts/hcsMessages.ts";
import {
  HcsMessageError,
  assembleChunks,
  base64ToBytes,
  bytesToBase64,
  decodeHcsMessage,
  encodeHcsMessage,
  type RawTopicMessage,
} from "../src/hcs.ts";
import { buildVaultRules, rulesHash } from "../src/rules.ts";

const ledgerMessage = {
  v: 1,
  type: "ledger-line",
  line: {
    kind: "revenue",
    amount: "50000",
    asset: "USDC",
    counterparty: "0.0.7019300",
    txId: "0.0.6514537-1796900000-123456789",
    receiptHash: keccak256(toBytes("receipt")),
    at: 1796900000,
  },
} as const;

/** A machine proof with a quote of about 5 KB: several chunks, as in real life. */
const proof = {
  v: 1,
  type: "machine-proof",
  role: "inference",
  address: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  hpkePublicKey: keccak256(toBytes("hpke public")),
  composeHash: keccak256(toBytes("compose")),
  quote: bytesToBase64(new Uint8Array(3700).map((_, i) => (i * 7) % 256)),
  osImage: "dstack-0.6.6",
  vmSize: "tdx.small",
} as const;

/** Splits bytes in 1024-byte chunks as the Hedera SDK does, and returns them as the mirror node would. */
function asMirrorChunks(bytes: Uint8Array, firstSequence: number, validStart = "1796900000.000000001"): RawTopicMessage[] {
  const total = Math.ceil(bytes.length / 1024);
  return Array.from({ length: total }, (_, i) => ({
    consensus_timestamp: `17969000${String(10 + i).padStart(2, "0")}.000000000`,
    sequence_number: firstSequence + i,
    message: bytesToBase64(bytes.subarray(i * 1024, (i + 1) * 1024)),
    payer_account_id: "0.0.7019100",
    chunk_info: {
      number: i + 1,
      total,
      initial_transaction_id: { account_id: "0.0.7019100", transaction_valid_start: validStart, nonce: 0, scheduled: false },
    },
  }));
}

describe("encoding", () => {
  it("writes canonical JSON and fits a ledger line in one chunk", () => {
    const bytes = encodeHcsMessage(LedgerLineMessageSchema, ledgerMessage, { singleChunk: true });
    expect(bytes.length).toBeLessThan(1024);
    expect(new TextDecoder().decode(bytes).startsWith('{"line":{"amount":"50000","asset":"USDC",')).toBe(true);
  });

  it("refuses an invalid message, and a single-chunk message over 1024 bytes", () => {
    expect(() => encodeHcsMessage(LedgerLineMessageSchema, { ...ledgerMessage, v: 2 } as never)).toThrow(HcsMessageError);
    expect(() => encodeHcsMessage(MachinesTopicMessageSchema, proof, { singleChunk: true })).toThrow(/one HCS chunk/);
    expect(encodeHcsMessage(MachinesTopicMessageSchema, proof).length).toBeGreaterThan(4 * 1024);
  });

  it("keeps a set-rules order with the demo rules in one chunk", () => {
    const rules = buildVaultRules({
      tokens: { "0.0.5449": { dailyCap: 2_000_000n, maxPerOp: 500_000n }, "0.0.429274": { dailyCap: 400_000n, maxPerOp: 400_000n } },
      topUpDailyCap: 400_000n,
      recipients: ["0x0000000000000000000000000000000000159398", "0x0000000000000000000000000000000000004b40"],
      guardian: null,
      endsAt: 1796947200,
    });
    const order = { v: 1, type: "order", order: { op: "set-rules", rules, rulesHash: rulesHash(rules) } } as const;
    expect(encodeHcsMessage(OrderMessageSchema, order, { singleChunk: true }).length).toBeLessThan(1024);
  });
});

describe("decoding", () => {
  it("round-trips through base64, as read from the mirror node", () => {
    const bytes = encodeHcsMessage(LedgerLineMessageSchema, ledgerMessage);
    expect(decodeHcsMessage(LedgerLineMessageSchema, { base64: bytesToBase64(bytes) })).toEqual({ ok: true, message: ledgerMessage });
  });

  it("never throws on bad input", () => {
    expect(decodeHcsMessage(LedgerLineMessageSchema, { base64: "%%%" })).toEqual({ ok: false, reason: "not UTF-8 text" });
    expect(decodeHcsMessage(LedgerLineMessageSchema, new Uint8Array([0xff, 0xfe]))).toEqual({ ok: false, reason: "not UTF-8 text" });
    expect(decodeHcsMessage(LedgerLineMessageSchema, new TextEncoder().encode("{oops"))).toEqual({ ok: false, reason: "not JSON" });
    expect(decodeHcsMessage(LedgerLineMessageSchema, new TextEncoder().encode('{"v":1}')).ok).toBe(false);
  });

  it("converts base64 without Node's Buffer", () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    expect(bytesToBase64(new TextEncoder().encode("hi"))).toBe("aGk=");
    expect(() => base64ToBytes("aGk")).toThrow(HcsMessageError);
  });
});

describe("chunk reassembly", () => {
  const bytes = encodeHcsMessage(MachinesTopicMessageSchema, proof);

  it("joins chunks in any order, and keeps the first chunk's sequence number", () => {
    const chunks = asMirrorChunks(bytes, 1);
    const { messages, incompleteChunks } = assembleChunks([...chunks].reverse());
    expect(incompleteChunks).toBe(0);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.sequenceNumber).toBe(1);
    expect(messages[0]!.lastSequenceNumber).toBe(chunks.length);
    expect(chunks.length).toBeGreaterThan(4);
    expect(decodeHcsMessage(MachinesTopicMessageSchema, messages[0]!.bytes)).toEqual({ ok: true, message: proof });
  });

  it("ignores a repeated chunk", () => {
    const chunks = asMirrorChunks(bytes, 1);
    expect(assembleChunks([...chunks, chunks[0]!]).messages).toHaveLength(1);
  });

  it("keeps single messages and resumes before an incomplete one", () => {
    const single: RawTopicMessage = {
      consensus_timestamp: "1796899999.000000005",
      sequence_number: 1,
      message: bytesToBase64(encodeHcsMessage(LedgerLineMessageSchema, ledgerMessage)),
      payer_account_id: "0.0.7019100",
      chunk_info: { number: 1, total: 1, initial_transaction_id: { account_id: "0.0.7019100", transaction_valid_start: "1796899998.000000000" } },
    };
    const partial = asMirrorChunks(bytes, 2).slice(0, 1);
    const result = assembleChunks([single, ...partial]);
    expect(result.messages.map((m) => m.sequenceNumber)).toEqual([1]);
    expect(result.incompleteChunks).toBe(1);
    expect(result.resumeAfter).toBe("1796900009.999999999");
  });

  it("resumes after the last message when everything is complete, and handles an empty page", () => {
    expect(assembleChunks(asMirrorChunks(bytes, 1)).resumeAfter).toBe(asMirrorChunks(bytes, 1).at(-1)!.consensus_timestamp);
    expect(assembleChunks([])).toEqual({ messages: [], resumeAfter: null, incompleteChunks: 0 });
  });
});
