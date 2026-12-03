/**
 * The dstack event log of a TDX machine, replayed against RTMR3 (the runtime measurement).
 *
 * dstack extends RTMR3 with its runtime events (`app-id`, `compose-hash`, `instance-id`, …):
 *   digest = sha384(event_type as u32 little-endian ‖ ":" ‖ event name ‖ ":" ‖ payload)
 *   RTMR3  = fold over the IMR 3 events, from 48 zero bytes: sha384(RTMR3 ‖ digest)
 * (dstack `cc-eventlog` / `tdx-attest`, event type `DSTACK_EVENT_TAG` = 0x08000001.)
 *
 * The event log is served by the machine and proves nothing alone: only its replay equal to the
 * RTMR3 of a verified quote does. The `compose-hash` event then names the app-compose that
 * really runs, with its digest recomputed from its payload (a digest copied from another event
 * cannot carry another payload).
 */
import { createHash } from "node:crypto";
import { bytesToHex, hexToBytes, type Hex } from "viem";

export const DSTACK_EVENT_TAG = 0x08000001;
export const RTMR_LENGTH = 48;

export class EventLogError extends Error {
  override name = "EventLogError";
}

type Event = { imr: number; event_type: number; digest: string; event: string; event_payload: string };

const sha384 = (...parts: Uint8Array[]): Uint8Array => {
  const h = createHash("sha384");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};

function hexField(value: unknown, what: string): Uint8Array {
  if (typeof value !== "string" || !/^(0x)?([0-9a-fA-F]{2})*$/.test(value)) throw new EventLogError(`${what} is not hex`);
  return hexToBytes(`0x${value.replace(/^0x/, "")}`);
}

function readEvents(eventLog: readonly unknown[]): Event[] {
  return eventLog.map((raw, i) => {
    if (typeof raw !== "object" || raw === null) throw new EventLogError(`event ${i} is not an object`);
    const e = raw as Record<string, unknown>;
    if (!Number.isInteger(e["imr"]) || !Number.isInteger(e["event_type"])) throw new EventLogError(`event ${i} has no imr or event_type`);
    return {
      imr: e["imr"] as number,
      event_type: e["event_type"] as number,
      digest: typeof e["digest"] === "string" ? e["digest"] : "",
      event: typeof e["event"] === "string" ? e["event"] : "",
      event_payload: typeof e["event_payload"] === "string" ? e["event_payload"] : "",
    };
  });
}

/** The digest dstack writes for a runtime event. */
export function runtimeEventDigest(eventType: number, event: string, payload: Uint8Array): Uint8Array {
  const type = new Uint8Array(4);
  new DataView(type.buffer).setUint32(0, eventType >>> 0, true);
  const colon = new TextEncoder().encode(":");
  return sha384(type, colon, new TextEncoder().encode(event), colon, payload);
}

/** RTMR `imr` replayed from the event log (48 zero bytes, then sha384(mr ‖ digest) per event). */
export function replayRtmr(eventLog: readonly unknown[], imr = 3): Hex {
  let mr: Uint8Array = new Uint8Array(RTMR_LENGTH);
  for (const e of readEvents(eventLog)) {
    if (e.imr !== imr) continue;
    const digest = hexField(e.digest, "an event digest");
    if (digest.length > RTMR_LENGTH) throw new EventLogError("an event digest is longer than 48 bytes");
    const padded = new Uint8Array(RTMR_LENGTH);
    padded.set(digest);
    mr = sha384(mr, padded);
  }
  return bytesToHex(mr);
}

/** One runtime event's payload as a compose hash: 32 raw bytes, or its 64 hex characters in ASCII. */
function payloadComposeHash(payload: Uint8Array): Hex | null {
  if (payload.length === 32) return bytesToHex(payload);
  if (payload.length === 64) {
    const text = new TextDecoder().decode(payload);
    if (/^[0-9a-f]{64}$/i.test(text)) return `0x${text.toLowerCase()}`;
  }
  return null;
}

/**
 * The compose hash measured in RTMR3: the event log must replay to `rtMr3` (taken from a verified
 * quote), hold exactly one `compose-hash` event in IMR 3, with dstack's event type and a digest
 * recomputed from its payload. Throws `EventLogError` otherwise.
 */
export function composeHashFromEventLog(eventLog: readonly unknown[], rtMr3: Hex): Hex {
  const replayed = replayRtmr(eventLog, 3);
  if (replayed.toLowerCase() !== rtMr3.toLowerCase()) throw new EventLogError("the event log does not replay to the quote's RTMR3");
  const events = readEvents(eventLog).filter((e) => e.imr === 3 && e.event === "compose-hash");
  if (events.length !== 1) throw new EventLogError(`the event log holds ${events.length} compose-hash events in IMR 3; one expected`);
  const event = events[0]!;
  if (event.event_type !== DSTACK_EVENT_TAG) throw new EventLogError("the compose-hash event is not a dstack runtime event");
  const payload = hexField(event.event_payload, "the compose-hash payload");
  const digest = hexField(event.digest, "the compose-hash digest");
  if (bytesToHex(digest) !== bytesToHex(runtimeEventDigest(event.event_type, event.event, payload))) throw new EventLogError("the compose-hash digest is not its payload's");
  const hash = payloadComposeHash(payload);
  if (hash === null) throw new EventLogError("the compose-hash payload is not a 32-byte hash");
  return hash;
}
