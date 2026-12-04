/**
 * "Is the process on the bridge port really our bridge?" (red team L2, docs/security-review.md).
 *
 * Any local process, of any user, may bind 127.0.0.1:<bridge port> while the bridge is down. Before
 * `<name> claude` hands the coding assistant the bridge's address and the local token, it sends a
 * fresh nonce to `GET /local/status`; the bridge answers with HMAC-SHA256(token, port ‖ nonce), which
 * only a process that can read the 0600 `bridge-token` file can compute. The token itself never travels.
 *
 * The port is in the proof (red team round 2, P1, docs/security-review-2.md): the bridge gives its proof
 * without the token, so a process on another port could forward the launcher's nonce to the real bridge
 * (running on a port the launcher was not told) and pass its answer as its own. The bridge signs the port
 * it listens on, the launcher checks the port it dialled: a relayed proof names the wrong port.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const BRIDGE_NONCE_HEADER = "x-bridge-nonce";
export const BRIDGE_PROOF_HEADER = "x-bridge-proof";

const HEX_32 = /^[0-9a-f]{64}$/;

export const newBridgeNonce = (): string => randomBytes(32).toString("hex");

/** The proof of the bridge listening on 127.0.0.1:`port` for `nonce`, or null when the nonce is not 32 bytes of lowercase hex. */
export function bridgeProof(token: string, port: number, nonce: string): string | null {
  if (!HEX_32.test(nonce) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return createHmac("sha256", token).update(`bridge-proof:127.0.0.1:${port}:${nonce}`).digest("hex");
}

/** Constant-time check of the proof the process on 127.0.0.1:`port` returned. */
export function checkBridgeProof(token: string, port: number, nonce: string, proof: string | null): boolean {
  const expected = bridgeProof(token, port, nonce);
  if (expected === null || proof === null || !HEX_32.test(proof)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"));
}
