/**
 * A fake TEE for tests and for running a machine on a laptop (`TEE=mock`): it answers like
 * dstack's guest agent (a v1 versioned attestation in MessagePack) with a quote that carries the
 * requested report data and measurements but no valid signature. No verifier, on chain or off,
 * accepts it: a mock machine can never be admitted.
 */
import { encode } from "@msgpack/msgpack";
import { hexToBytes, sha256, stringToBytes, type Hex } from "viem";
import { DSTACK_EVENT_TAG, replayRtmr, runtimeEventDigest } from "./eventLog.ts";
import { decodeVersionedAttestation, type AttestationEvidence, type TeeAttester, type TeeInfo } from "./evidence.ts";
import { buildFakeTdxQuote, mrConfigIdFor } from "./tdxQuote.ts";

export type MockAttesterOptions = {
  /** The app-compose text the fake VM runs (its sha256 is the compose hash). */
  appCompose?: string;
  dstackVersion?: string;
  measurements?: { mrTd?: Hex; rtMr0?: Hex; rtMr1?: Hex; rtMr2?: Hex; rtMr3?: Hex };
  /** Serve a compose-hash event for this hash instead of the real one (RTMR3 still replays it). */
  eventComposeHash?: Hex;
  /** Write MRCONFIGID as dstack's VMM does (`use_mrconfigid`); default true. */
  bindComposeInMrConfigId?: boolean;
  /** Return this report data instead of the requested one (to test the kit's own check). */
  overrideReportData?: Uint8Array;
};

export const MOCK_APP_COMPOSE = '{"manifest_version":2,"name":"mock","public_logs":false,"public_sysinfo":false,"public_tcbinfo":true,"runner":"docker-compose"}';

export function createMockAttester(options: MockAttesterOptions = {}): TeeAttester & { calls: number } {
  const appCompose = options.appCompose ?? MOCK_APP_COMPOSE;
  const composeHash = sha256(stringToBytes(appCompose));
  const state = { calls: 0 };
  // dstack's runtime events in IMR 3; RTMR3 is their replay unless a test sets it
  const runtimeEvent = (event: string, payload: Uint8Array) => ({ imr: 3, event_type: DSTACK_EVENT_TAG, digest: runtimeEventDigest(DSTACK_EVENT_TAG, event, payload), event, event_payload: payload });
  const eventLog = [
    runtimeEvent("app-id", new Uint8Array(20).fill(0xa9)),
    runtimeEvent("compose-hash", hexToBytes(options.eventComposeHash ?? composeHash)),
    runtimeEvent("instance-id", new Uint8Array(20).fill(0x1d)),
  ];
  const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  const rtMr3 = options.measurements?.rtMr3 ?? replayRtmr(eventLog.map((e) => ({ ...e, digest: toHex(e.digest), event_payload: toHex(e.event_payload) })));
  return {
    get calls() {
      return state.calls;
    },
    async attest(reportData: Uint8Array): Promise<AttestationEvidence> {
      state.calls++;
      if (reportData.length < 1 || reportData.length > 64) throw new Error("report data must be 1 to 64 bytes");
      const padded = new Uint8Array(64);
      padded.set(options.overrideReportData ?? reportData, 0);
      const quote = buildFakeTdxQuote({
        ...options.measurements,
        rtMr3,
        mrConfigId: options.bindComposeInMrConfigId === false ? undefined : mrConfigIdFor(composeHash),
        reportData: padded,
        // each quote differs, as real ones do (their ECDSA signature is randomized): a quote admits once
        userData: new Uint8Array(new Uint32Array([state.calls]).buffer),
      });
      const raw = encode({
        version: 1,
        platform: {
          kind: "tdx",
          data: {
            quote,
            event_log: eventLog,
          },
        },
        stack: { kind: "dstack", data: { report_data: padded, runtime_events: [], config: "" } },
      });
      return decodeVersionedAttestation(raw);
    },
    async info(): Promise<TeeInfo> {
      return { composeHash, appCompose, dstackVersion: options.dstackVersion ?? "0.6.6" };
    },
  };
}
