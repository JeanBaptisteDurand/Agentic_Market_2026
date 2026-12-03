/**
 * The Intel proof of a machine, as dstack's guest agent gives it (`@phala/dstack-sdk` 0.6.0,
 * `DstackClient.attest(reportData)`, guest API v1).
 *
 * `attest` returns a *versioned attestation* (dstack `docs/guest-api-v1.md`, "Extracting a quote
 * from an attestation"): a MessagePack map written by `rmp_serde::to_vec_named`:
 *
 *   { "version": 1,
 *     "platform": { "kind": "tdx", "data": { "quote": <bytes>, "event_log": [TdxEvent…] } },
 *     "stack":    { "kind": "dstack", "data": { "report_data": <64 bytes>, "runtime_events": […], "config": "…" } } }
 *
 * A legacy form starts with the byte 0x00 (SCALE, from the frozen v0 surface): refused here,
 * since v1 `Attest` never returns it. Byte fields may come as MessagePack `bin` or as arrays of
 * integers (a plain `Vec<u8>` in rmp_serde), so both are read.
 */
import { decode } from "@msgpack/msgpack";

export class AttestationFormatError extends Error {
  override name = "AttestationFormatError";
}

/** What the kit keeps from one `attest` call. */
export type AttestationEvidence = {
  /** `platform.kind`: `tdx` (or `gcp-tdx`). */
  platform: string;
  /** The raw TDX quote (`platform.data.quote`), what `admit` and the verifier check. */
  quote: Uint8Array;
  /** The TDX event log (`platform.data.event_log`), in dstack's JSON form (byte fields as hex). */
  eventLog: unknown[];
  /** The 64 bytes dstack attested (`stack.data.report_data`). */
  reportData: Uint8Array;
  /** The whole versioned attestation, for `dstack-verifier` and the Phala trust tools. */
  raw: Uint8Array;
};

/** What the guest agent says about the app (not attested by itself: the quote is the proof). */
export type TeeInfo = {
  /** sha256 of `app-compose.json`, as dstack measures it (RTMR3, and MRCONFIGID when its VMM sets it). */
  composeHash: `0x${string}`;
  /** The app-compose document, verbatim (its sha256 is `composeHash`); null when unknown. */
  appCompose: string | null;
  /** The guest agent's version (`0.6.6` expected, I14). */
  dstackVersion: string;
};

/** The kit's view of the TEE: a real dstack agent in a VM, a fake one in tests. */
export interface TeeAttester {
  /** One proof over 1 to 64 bytes of report data (the kit passes the 32-byte REPORTDATA). */
  attest(reportData: Uint8Array): Promise<AttestationEvidence>;
  info(): Promise<TeeInfo>;
}

type Unknown = Record<string, unknown>;

function isMap(value: unknown): value is Unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

/** Bytes from MessagePack: `bin` (Uint8Array) or an array of integers 0..255. */
export function msgpackBytes(value: unknown, what: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value) && value.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return Uint8Array.from(value as number[]);
  throw new AttestationFormatError(`${what} is not a byte string`);
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** One TDX event in dstack's JSON form (`serde_human_bytes`: byte fields as lowercase hex, no `0x`). */
function eventToJson(event: unknown): unknown {
  if (!isMap(event)) throw new AttestationFormatError("an event of the event log is not a map");
  const out: Unknown = {};
  for (const [key, value] of Object.entries(event)) {
    if (key === "digest" || key === "event_payload") out[key] = hex(msgpackBytes(value, `event ${key}`));
    else if (value instanceof Uint8Array) out[key] = hex(value);
    else out[key] = value;
  }
  return out;
}

/** Decodes the versioned attestation returned by `attest` (v1, MessagePack). */
export function decodeVersionedAttestation(raw: Uint8Array): AttestationEvidence {
  if (raw.length === 0) throw new AttestationFormatError("empty attestation");
  if (raw[0] === 0x00) throw new AttestationFormatError("legacy SCALE attestation (v0 surface): not supported");
  let value: unknown;
  try {
    value = decode(raw);
  } catch {
    throw new AttestationFormatError("the attestation is not MessagePack");
  }
  if (!isMap(value)) throw new AttestationFormatError("the attestation is not a map");
  const platform = value["platform"];
  const stack = value["stack"];
  if (!isMap(platform) || !isMap(stack)) throw new AttestationFormatError("platform or stack is missing");
  const kind = platform["kind"];
  if (kind !== "tdx" && kind !== "gcp-tdx") throw new AttestationFormatError(`platform ${String(kind)} has no TDX quote`);
  const pdata = platform["data"];
  const sdata = stack["data"];
  if (!isMap(pdata) || !isMap(sdata)) throw new AttestationFormatError("platform.data or stack.data is missing");
  const quote = msgpackBytes(pdata["quote"], "platform.data.quote");
  const log = pdata["event_log"];
  if (!Array.isArray(log)) throw new AttestationFormatError("platform.data.event_log is not a list");
  const reportData = msgpackBytes(sdata["report_data"], "stack.data.report_data");
  if (reportData.length !== 64) throw new AttestationFormatError("stack.data.report_data must be 64 bytes");
  return { platform: kind, quote, eventLog: log.map(eventToJson), reportData, raw };
}
