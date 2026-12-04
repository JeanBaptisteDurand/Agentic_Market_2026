/**
 * "Is the process on the bridge port really our bridge?" (red team L2, docs/security-review.md).
 *
 * Any local process, of any user, may bind 127.0.0.1:<bridge port> while the bridge is down. Before
 * `<name> claude` hands the coding assistant the bridge's address and the local token, it sends a
 * fresh nonce to `GET /local/status`; the bridge answers with HMAC-SHA256(token, nonce), which only
 * a process that can read the 0600 `bridge-token` file can compute. The token itself never travels.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const BRIDGE_NONCE_HEADER = "x-bridge-nonce";
export const BRIDGE_PROOF_HEADER = "x-bridge-proof";

const HEX_32 = /^[0-9a-f]{64}$/;

export const newBridgeNonce = (): string => randomBytes(32).toString("hex");

/** The proof for `nonce`, or null when the nonce is not 32 bytes of lowercase hex. */
export function bridgeProof(token: string, nonce: string): string | null {
  if (!HEX_32.test(nonce)) return null;
  return createHmac("sha256", token).update(`bridge-proof:${nonce}`).digest("hex");
}

/** Constant-time check of the proof a process on the bridge port returned. */
export function checkBridgeProof(token: string, nonce: string, proof: string | null): boolean {
  const expected = bridgeProof(token, nonce);
  if (expected === null || proof === null || !HEX_32.test(proof)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"));
}
