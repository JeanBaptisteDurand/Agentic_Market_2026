/**
 * The key of a raw Intel TDX quote that no third party can vary: what `EnclaveRegistry` stores in
 * `quoteUsed` and in an admission's `quoteHash` (route A computes it; route C's verifier signs it).
 * The twin of `contracts/src/libraries/TdxQuote.sol`, tested on the same vector.
 *
 * keccak256(signed part ‖ r): the signed part is the header and the TD report (632 bytes for a v4
 * quote; 54 + body size for a v5, whose body size is the little-endian uint32 at bytes 50..53),
 * and `r` is the first 32 bytes of the ECDSA signature, right after the 4-byte auth data size.
 * Appended bytes and the signature (r, n − s), which Automata's verifier accepts, keep the key.
 */
import { concat, hexToBytes, keccak256, type Hex } from "viem";

const HEADER_LENGTH = 48;
const V4_SIGNED_LENGTH = 632;
const V5_DESCRIPTOR_LENGTH = 6;

/** The length of the part of `quote` its attestation key signed (header and body). */
export function quoteSignedLength(quote: Uint8Array): number {
  if (quote.length < HEADER_LENGTH + V5_DESCRIPTOR_LENGTH) throw new Error("TdxQuote: quote too short");
  const version = quote[0]! | (quote[1]! << 8);
  if (version === 4) return V4_SIGNED_LENGTH;
  if (version !== 5) throw new Error("TdxQuote: unsupported quote version");
  const size = (quote[50]! | (quote[51]! << 8) | (quote[52]! << 16)) + quote[53]! * 2 ** 24;
  return HEADER_LENGTH + V5_DESCRIPTOR_LENGTH + size;
}

/** `EnclaveRegistry.quoteKey(quote)`. Throws on a quote the contract would refuse. */
export function quoteKey(quote: Uint8Array | Hex): Hex {
  const bytes = typeof quote === "string" ? hexToBytes(quote) : quote;
  const signed = quoteSignedLength(bytes);
  if (bytes.length < signed + 4 + 64) throw new Error("TdxQuote: quote too short");
  return keccak256(concat([bytes.subarray(0, signed), bytes.subarray(signed + 4, signed + 36)]));
}
