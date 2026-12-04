/**
 * The owner's signature of a launch (red team goal 6, docs/contracts/fleet-host-api.md): the fleet
 * host takes a launch only when it is signed by the key the mirror node shows for the account that
 * owns the vault. The MCP signs with the owner key of `owner.json` (never the `init` wallet, I11),
 * automatically, right before it sends the sealed launch; nothing for the person to do.
 *
 * Signed bytes: the canonical JSON (sdk) of `{ domain: "fleet-launch/v1", host, expiresAt, launch }`,
 * `launch` being the body without `auth`, `host` the fleet host's admitted address, `expiresAt`
 * (unix seconds) 5 minutes ahead. The host's check is `enclave/fleet-host/src/host/launchAuth.ts`.
 */
import { canonicalJsonBytes } from "@am/sdk";
import { bytesToHex, type Hex } from "viem";
import type { OwnerSigner } from "./ownerChain.ts";

export const LAUNCH_AUTH_DOMAIN = "fleet-launch/v1";
/** How long a signed launch stays valid (the host accepts 10 minutes at most). */
export const LAUNCH_AUTH_TTL_SECONDS = 300;

export type LaunchAuth = { v: 1; host: string; expiresAt: number; signature: Hex };

export function launchAuthMessage(launch: Record<string, unknown>, host: string, expiresAt: number): Uint8Array {
  return canonicalJsonBytes({ domain: LAUNCH_AUTH_DOMAIN, host: host.toLowerCase(), expiresAt, launch });
}

/** The launch body with its `auth`: signed for `host`, valid `LAUNCH_AUTH_TTL_SECONDS` from `nowMs`. */
export function signLaunch<T extends Record<string, unknown>>(signer: OwnerSigner, launch: T, host: string, nowMs: number): T & { auth: LaunchAuth } {
  const expiresAt = Math.floor(nowMs / 1000) + LAUNCH_AUTH_TTL_SECONDS;
  const signature = bytesToHex(signer.sign(launchAuthMessage(launch, host, expiresAt)));
  return { ...launch, auth: { v: 1, host: host.toLowerCase(), expiresAt, signature } };
}
