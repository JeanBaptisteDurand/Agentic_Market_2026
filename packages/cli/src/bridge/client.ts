/**
 * How a local program reaches the bridge (`<name> claude`, `<name> leaks`, the measurement runner):
 * first prove that the process on the port is the bridge, then send the local token.
 *
 * The proof (red team L2, `proof.ts`): `GET /local/status` with a fresh nonce and **without** the
 * token; the bridge answers `401` (no token) with `x-bridge-proof` = HMAC(token, nonce). Only a
 * process that can read the 0600 `bridge-token` file can compute it, so the token is never handed
 * to a squatter of the port. Exported as `@am/cli/bridge-client`.
 */
import { resolveConfigDir, type Env } from "../config.ts";
import { readBridgeToken } from "../wallets.ts";
import { bridgeAuthHeaders } from "./auth.ts";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, checkBridgeProof, newBridgeNonce } from "./proof.ts";

export { bridgeAuthHeaders } from "./auth.ts";
export { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, bridgeProof } from "./proof.ts";

export type BridgeContact =
  | { ok: true; url: string; headers: { authorization: string } }
  | { ok: false; reason: "down" | "not-the-bridge" };

/** Checks the bridge's proof on 127.0.0.1:`port`; only then returns the headers that carry the token. */
export async function contactBridge(fetchFn: typeof globalThis.fetch, port: number, token: string): Promise<BridgeContact> {
  const url = `http://127.0.0.1:${port}`;
  const nonce = newBridgeNonce();
  let proof: string | null;
  try {
    const response = await fetchFn(`${url}/local/status`, { headers: { accept: "application/json", [BRIDGE_NONCE_HEADER]: nonce } });
    await response.arrayBuffer().catch(() => undefined);
    proof = response.headers.get(BRIDGE_PROOF_HEADER);
  } catch {
    return { ok: false, reason: "down" };
  }
  // A process on the port that cannot prove it knows the token gets nothing (not even the token).
  if (!checkBridgeProof(token, nonce, proof)) return { ok: false, reason: "not-the-bridge" };
  return { ok: true, url, headers: bridgeAuthHeaders(token) };
}

/** The local token of the config folder the CLI would use with this environment (null before `init` or `up`). */
export function localBridgeToken(env: Env = process.env, home?: string): Promise<string | null> {
  return readBridgeToken(resolveConfigDir(env, home));
}
