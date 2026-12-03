import { createHash } from "node:crypto";
import { encode } from "@msgpack/msgpack";
import { bytesToHex, hexToBytes, sha256, stringToBytes } from "viem";
import { describe, expect, it } from "vitest";
import { AttestationDocumentSchema, attestationDocument, proveMachine } from "../src/attestation/document.ts";
import { AttestationFormatError, decodeVersionedAttestation } from "../src/attestation/evidence.ts";
import { composeHashFromEventLog, DSTACK_EVENT_TAG, EventLogError, replayRtmr, runtimeEventDigest } from "../src/attestation/eventLog.ts";
import { createMockAttester, MOCK_APP_COMPOSE } from "../src/attestation/mock.ts";
import { buildFakeTdxQuote, composeHashFromMrConfigId, mrConfigIdFor, parseTdxQuote } from "../src/attestation/tdxQuote.ts";
import { reportDataFor } from "../src/reportData.ts";
import { testKeys } from "./helpers.ts";

describe("dstack versioned attestation (v1, MessagePack)", () => {
  const reportData = new Uint8Array(64).fill(9);
  const quote = buildFakeTdxQuote({ reportData });

  it("reads quote, event log and report data, with byte fields as bin or as integer arrays", () => {
    for (const asArray of [false, true]) {
      const bytes = (b: Uint8Array) => (asArray ? Array.from(b) : b);
      const raw = encode({
        version: 1,
        platform: { kind: "tdx", data: { quote: bytes(quote), event_log: [{ imr: 3, event_type: 1, digest: new Uint8Array([1, 2]), event: "app-id", event_payload: new Uint8Array([0xab]) }] } },
        stack: { kind: "dstack", data: { report_data: bytes(reportData), runtime_events: [], config: "" } },
      });
      const evidence = decodeVersionedAttestation(raw);
      expect(evidence.platform).toBe("tdx");
      expect(bytesToHex(evidence.quote)).toBe(bytesToHex(quote));
      expect(evidence.reportData).toEqual(reportData);
      expect(evidence.eventLog).toEqual([{ imr: 3, event_type: 1, digest: "0102", event: "app-id", event_payload: "ab" }]);
    }
  });

  it("refuses the legacy SCALE form, other platforms and short report data", () => {
    expect(() => decodeVersionedAttestation(new Uint8Array([0, 1, 2]))).toThrow(AttestationFormatError);
    const nitro = encode({ version: 1, platform: { kind: "nitro-enclave", data: { nsm_quote: new Uint8Array(4) } }, stack: { kind: "dstack", data: { report_data: reportData } } });
    expect(() => decodeVersionedAttestation(nitro)).toThrow(/no TDX quote/);
    const short = encode({ version: 1, platform: { kind: "tdx", data: { quote, event_log: [] } }, stack: { kind: "dstack", data: { report_data: new Uint8Array(32) } } });
    expect(() => decodeVersionedAttestation(short)).toThrow(/64 bytes/);
  });
});

describe("TDX quote", () => {
  it("parses the TD report fields and the debug bit", () => {
    const composeHash = sha256(stringToBytes("compose"));
    const quote = buildFakeTdxQuote({ reportData: new Uint8Array(64).fill(5), mrConfigId: mrConfigIdFor(composeHash), debug: true });
    const report = parseTdxQuote(quote);
    expect(report.quoteVersion).toBe(4);
    expect(report.mrTd).toBe(`0x${"a1".repeat(48)}`);
    expect(report.rtMr2).toBe(`0x${"b2".repeat(48)}`);
    expect(report.reportData).toBe(`0x${"05".repeat(64)}`);
    expect(report.debug).toBe(true);
    expect(composeHashFromMrConfigId(report.mrConfigId)).toBe(composeHash);
    expect(composeHashFromMrConfigId(`0x${"00".repeat(48)}`)).toBeNull();
  });

  it("refuses a non-TDX or truncated quote", () => {
    const quote = buildFakeTdxQuote({ reportData: new Uint8Array(64) });
    const sgx = quote.slice();
    sgx[4] = 0;
    expect(() => parseTdxQuote(sgx)).toThrow(/not a TDX quote/);
    expect(() => parseTdxQuote(quote.subarray(0, 100))).toThrow(/too short/);
  });
});

describe("the machine's proof and /attestation", () => {
  it("binds REPORTDATA to the keys and role, and serves only public data", async () => {
    const keys = await testKeys();
    const attester = createMockAttester();
    const proof = await proveMachine(keys, "inference", attester);
    expect(proof.reportData).toBe(reportDataFor(keys.address, keys.hpkePublicKey, "inference"));
    const doc = attestationDocument(keys, proof, { erc8004AgentId: 212n, ledgerTopic: "0.0.7019030", account: "0.0.7019029" }, "0.1.0");
    expect(AttestationDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc).toMatchObject({ v: 1, role: "inference", address: keys.address, dstack: "0.6.6", erc8004: { agentId: "212" }, ledgerTopic: "0.0.7019030" });
    expect(doc.composeHash).toBe(sha256(stringToBytes(MOCK_APP_COMPOSE)));
    // the quote served carries REPORTDATA in its TD report
    expect(parseTdxQuote(doc.quote as `0x${string}`).reportData.slice(0, 66)).toBe(proof.reportData);
    expect(hexToBytes(doc.reportData as `0x${string}`)).toHaveLength(32);
  });

  it("refuses to serve a proof whose report data is not ours", async () => {
    const keys = await testKeys();
    const attester = createMockAttester({ overrideReportData: new Uint8Array(32).fill(1) });
    await expect(proveMachine(keys, "inference", attester)).rejects.toThrow(/not our REPORTDATA/);
  });
});

describe("the event log replayed to RTMR3", () => {
  it("a mock machine's log replays to its quote's RTMR3 and names its compose hash", async () => {
    const attester = createMockAttester();
    const evidence = await attester.attest(new Uint8Array(32).fill(1));
    const report = parseTdxQuote(evidence.quote);
    expect(replayRtmr(evidence.eventLog)).toBe(report.rtMr3);
    expect(composeHashFromEventLog(evidence.eventLog, report.rtMr3)).toBe(sha256(stringToBytes(MOCK_APP_COMPOSE)));
  });

  it("follows dstack's fold: sha384(48 zero bytes ‖ digest) for one event, other IMRs ignored", () => {
    const payload = hexToBytes(`0x${"cc".repeat(32)}`);
    const digest = runtimeEventDigest(DSTACK_EVENT_TAG, "compose-hash", payload);
    const log = [
      { imr: 1, event_type: 1, digest: "ff".repeat(48), event: "", event_payload: "" },
      { imr: 3, event_type: DSTACK_EVENT_TAG, digest: Buffer.from(digest).toString("hex"), event: "compose-hash", event_payload: "cc".repeat(32) },
    ];
    const expected = createHash("sha384").update(new Uint8Array(48)).update(digest).digest("hex");
    expect(replayRtmr(log)).toBe(`0x${expected}`);
    expect(composeHashFromEventLog(log, `0x${expected}`)).toBe(`0x${"cc".repeat(32)}`);
    // the digest is dstack's: sha384(u32 LE type ‖ ":" ‖ name ‖ ":" ‖ payload)
    const pre = Buffer.concat([Buffer.from([0x01, 0x00, 0x00, 0x08]), Buffer.from(":compose-hash:"), Buffer.from(payload)]);
    expect(Buffer.from(digest).toString("hex")).toBe(createHash("sha384").update(pre).digest("hex"));
  });

  it("refuses a log that does not replay, a missing or doubled compose-hash event", () => {
    const rt = `0x${"00".repeat(48)}` as const;
    expect(() => composeHashFromEventLog([], `0x${"11".repeat(48)}`)).toThrow(EventLogError);
    expect(() => composeHashFromEventLog([], rt)).toThrow(/0 compose-hash/);
    const payload = hexToBytes(`0x${"cc".repeat(32)}`);
    const e = { imr: 3, event_type: DSTACK_EVENT_TAG, digest: Buffer.from(runtimeEventDigest(DSTACK_EVENT_TAG, "compose-hash", payload)).toString("hex"), event: "compose-hash", event_payload: "cc".repeat(32) };
    const two = [e, e];
    expect(() => composeHashFromEventLog(two, replayRtmr(two))).toThrow(/2 compose-hash/);
  });
});
