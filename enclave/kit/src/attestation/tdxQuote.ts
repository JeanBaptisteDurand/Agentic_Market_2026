/**
 * Reading the TD report inside an Intel TDX DCAP quote (version 4, or 5 with a TD report 1.0 or 1.5
 * body). This only parses: the signature chain is checked by Automata's verifier on chain
 * (route A) or by `@phala/dcap-qvl` off chain (route C).
 *
 * Layout (Intel TDX DCAP Quoting Library API, quote v4): a 48-byte header, then the TD report:
 *   tee_tcb_svn 16 · mr_seam 48 · mr_signer_seam 48 · seam_attributes 8 · td_attributes 8 · xfam 8 ·
 *   mr_td 48 · mr_config_id 48 · mr_owner 48 · mr_owner_config 48 · rt_mr0..3 48 each · report_data 64
 * Quote v5 inserts a body descriptor (type u16, size u32) between the header and the report.
 *
 * MRCONFIGID binds the compose when dstack's VMM sets it (contracts/README.md, route A):
 * `0x01 ‖ sha256(app-compose.json) ‖ 15 zero bytes`.
 */
import { bytesToHex, hexToBytes, type Hex } from "viem";

export class TdxQuoteError extends Error {
  override name = "TdxQuoteError";
}

export const TDX_TEE_TYPE = 0x81;
const HEADER_LENGTH = 48;
const TD_REPORT_10_LENGTH = 584;

export type TdReport = {
  quoteVersion: number;
  teeTcbSvn: Hex;
  mrSeam: Hex;
  tdAttributes: Hex;
  /** TDATTRIBUTES bit 0: a debug TD keeps its measurements but lets the host read its memory. */
  debug: boolean;
  xfam: Hex;
  mrTd: Hex;
  mrConfigId: Hex;
  mrOwner: Hex;
  mrOwnerConfig: Hex;
  rtMr0: Hex;
  rtMr1: Hex;
  rtMr2: Hex;
  rtMr3: Hex;
  reportData: Hex;
};

const u16 = (b: Uint8Array, o: number): number => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number): number => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/** Parses the TD report of a TDX quote. Throws `TdxQuoteError` on anything else. */
export function parseTdxQuote(quote: Uint8Array | Hex): TdReport {
  const b = typeof quote === "string" ? hexToBytes(quote) : quote;
  if (b.length < HEADER_LENGTH + TD_REPORT_10_LENGTH) throw new TdxQuoteError("quote too short for a TD report");
  const version = u16(b, 0);
  const teeType = u32(b, 4);
  if (teeType !== TDX_TEE_TYPE) throw new TdxQuoteError(`not a TDX quote (TEE type 0x${teeType.toString(16)})`);
  let body: number;
  if (version === 4) {
    body = HEADER_LENGTH;
  } else if (version === 5) {
    const bodyType = u16(b, HEADER_LENGTH);
    const bodySize = u32(b, HEADER_LENGTH + 2);
    if (bodyType !== 2 && bodyType !== 3) throw new TdxQuoteError(`quote v5 body type ${bodyType} is not a TD report`);
    if (bodySize < TD_REPORT_10_LENGTH) throw new TdxQuoteError("quote v5 body too short");
    body = HEADER_LENGTH + 6;
    if (b.length < body + TD_REPORT_10_LENGTH) throw new TdxQuoteError("quote too short for its TD report");
  } else {
    throw new TdxQuoteError(`unsupported quote version ${version}`);
  }
  const at = (offset: number, length: number): Hex => bytesToHex(b.subarray(body + offset, body + offset + length));
  const tdAttributes = b.subarray(body + 120, body + 128);
  return {
    quoteVersion: version,
    teeTcbSvn: at(0, 16),
    mrSeam: at(16, 48),
    tdAttributes: bytesToHex(tdAttributes),
    debug: (tdAttributes[0]! & 1) === 1,
    xfam: at(128, 8),
    mrTd: at(136, 48),
    mrConfigId: at(184, 48),
    mrOwner: at(232, 48),
    mrOwnerConfig: at(280, 48),
    rtMr0: at(328, 48),
    rtMr1: at(376, 48),
    rtMr2: at(424, 48),
    rtMr3: at(472, 48),
    reportData: at(520, 64),
  };
}

/** The compose hash bound in MRCONFIGID (`0x01 ‖ hash ‖ zeros`), or null when it holds none. */
export function composeHashFromMrConfigId(mrConfigId: Hex): Hex | null {
  const b = hexToBytes(mrConfigId);
  if (b.length !== 48 || b[0] !== 0x01) return null;
  for (let i = 33; i < 48; i++) if (b[i] !== 0) return null;
  return bytesToHex(b.subarray(1, 33));
}

/** MRCONFIGID as dstack writes it for a compose hash. */
export function mrConfigIdFor(composeHash: Hex): Hex {
  const out = new Uint8Array(48);
  out[0] = 0x01;
  out.set(hexToBytes(composeHash), 1);
  return bytesToHex(out);
}

export type FakeQuoteInput = {
  mrTd?: Hex;
  rtMr0?: Hex;
  rtMr1?: Hex;
  rtMr2?: Hex;
  rtMr3?: Hex;
  mrConfigId?: Hex;
  reportData: Uint8Array;
  debug?: boolean;
  /** The header's 20 bytes of user data (a counter makes each fake quote unique, as real ones are). */
  userData?: Uint8Array;
};

const filled = (byte: number, length: number): Uint8Array => new Uint8Array(length).fill(byte);

/**
 * Tests and local runs only: a quote v4 with the TD report fields set and no valid signature.
 * No verifier accepts it; it lets the parsers and the admission script run offline.
 */
export function buildFakeTdxQuote(input: FakeQuoteInput): Uint8Array {
  const out = new Uint8Array(HEADER_LENGTH + TD_REPORT_10_LENGTH + 4);
  out[0] = 4; // version 4
  out[2] = 2; // ECDSA-256 attestation key
  out[4] = TDX_TEE_TYPE;
  const put = (offset: number, value: Uint8Array | Hex | undefined, fallback: Uint8Array) => {
    const bytes = value === undefined ? fallback : typeof value === "string" ? hexToBytes(value) : value;
    out.set(bytes, HEADER_LENGTH + offset);
  };
  if (input.userData) out.set(input.userData.subarray(0, 20), 28);
  if (input.debug) out[HEADER_LENGTH + 120] = 1;
  put(136, input.mrTd, filled(0xa1, 48));
  put(184, input.mrConfigId, new Uint8Array(48));
  put(328, input.rtMr0, filled(0xb0, 48));
  put(376, input.rtMr1, filled(0xb1, 48));
  put(424, input.rtMr2, filled(0xb2, 48));
  put(472, input.rtMr3, filled(0xb3, 48));
  put(520, input.reportData, new Uint8Array(64));
  return out;
}
