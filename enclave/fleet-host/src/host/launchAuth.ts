/**
 * Authenticated launches (red team goal 6, "launches are not authenticated"). Anyone can seal a
 * request to the host's public key, so a launch must also carry the signature of the account that
 * owns the vault, made by the owner's MCP with the owner key (`owner.json`):
 *
 * - signed bytes: the canonical JSON (sdk) of `{ domain: "fleet-launch/v1", host, expiresAt, launch }`,
 *   where `launch` is the request body without its `auth` field, exactly as sent; `host` binds it to
 *   this host's admitted address, `expiresAt` (unix seconds, at most 10 minutes ahead) to a short
 *   validity;
 * - the key: the one the mirror node shows for `ownerAccount` (a single ECDSA secp256k1 or ED25519
 *   key; a key list is refused), read once and cached for one minute (read again once when a signature fails against a key older than 30 s); Hiero's `PublicKey.verify`
 *   (ECDSA over keccak256 of the bytes, as the Hiero SDK signs), an ECDSA signature with a low `s`
 *   only (`ecdsaHighS`: one signature per message and key);
 * - every check that needs no read runs first (shape, host, validity, the owner allowlist, a message
 *   already used), so a refused launch costs at most one mirror-node read per unknown account,
 *   itself bounded per minute.
 *
 * The vault's `owner()` must then be that account (its EVM address or its long-zero address):
 * `fleetHost.ts`, after its first chain read.
 *
 * A browser wallet (EIP-1193: MetaMask on Hedera testnet) cannot sign raw bytes with the account
 * key: it signs EIP-191 (`personal_sign`, with its prefix) only. So `auth.scheme` may be `"eip191"`:
 * the same canonical bytes, signed with `personal_sign` (the bytes given as hex), a 65-byte
 * signature `r ‖ s ‖ v`. The host recovers the signer with viem and takes it only when it is the EVM
 * address of the ECDSA key the mirror node shows for `ownerAccount` now (a key rotated since is
 * refused: an alias stays forever, the key does not). An ED25519 account, a key list or a threshold
 * key cannot sign this way. Same domain, host, validity and one-use rule as the raw signature.
 */
import { PublicKey } from "@hiero-ledger/sdk";
import { canonicalJsonBytes, keccak256CanonicalJson, toLongZeroAddress } from "@am/sdk";
import { hexToBytes, recoverMessageAddress, type Hex } from "viem";
import { z } from "zod";
import { lower, type Address } from "../chain/evm.ts";

export const LAUNCH_AUTH_DOMAIN = "fleet-launch/v1";
/** A launch signature is valid at most this long after it is made (the MCP signs right before sending). */
export const LAUNCH_AUTH_MAX_VALIDITY_SECONDS = 600;

export const LaunchAuthSchema = z.strictObject({
  v: z.literal(1),
  /** The fleet host's admitted address: a signature for another host is refused. */
  host: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  /** Unix seconds. */
  expiresAt: z.number().int().positive(),
  /**
   * `hedera` (absent = `hedera`): the raw signature of the account key, 64 bytes (ECDSA `r ‖ s` or
   * ED25519), as the MCP signs. `eip191`: a browser wallet's `personal_sign`, 65 bytes `r ‖ s ‖ v`.
   */
  scheme: z.enum(["hedera", "eip191"]).optional(),
  signature: z.string().regex(/^0x(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/),
}).refine((a) => (a.scheme === "eip191" ? a.signature.length === 132 : a.signature.length === 130), {
  message: "a raw signature is 64 bytes, an eip191 one 65",
  path: ["signature"],
});
export type LaunchAuth = z.infer<typeof LaunchAuthSchema>;

/** The key the mirror node shows for an account. `other`: a key list, a threshold key, or none. */
export type OwnerAccountKey = { keyType: "ecdsa" | "ed25519" | "other"; publicKey: string | null; evmAddress: Address | null };

/** The bytes the owner signs (and the host checks): the same function in the MCP (`packages/cli/src/mcp/fleet/launchAuth.ts`). */
export function launchAuthMessage(launch: Record<string, unknown>, host: string, expiresAt: number): Uint8Array {
  return canonicalJsonBytes({ domain: LAUNCH_AUTH_DOMAIN, host: lower(host), expiresAt, launch });
}

/** The mirror node's `key` of an account (`{ _type, key }`) as an `OwnerAccountKey`. */
export function ownerKeyFromMirror(json: unknown): OwnerAccountKey | null {
  if (typeof json !== "object" || json === null) return null;
  const a = json as { key?: { _type?: unknown; key?: unknown } | null; evm_address?: unknown; deleted?: unknown };
  if (a.deleted === true) return null;
  const evmAddress = typeof a.evm_address === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.evm_address) ? lower(a.evm_address) : null;
  const type = a.key?._type;
  const key = typeof a.key?.key === "string" ? a.key.key.toLowerCase() : null;
  if (type === "ECDSA_SECP256K1" && key !== null && /^0[23][0-9a-f]{64}$/.test(key)) return { keyType: "ecdsa", publicKey: key, evmAddress };
  if (type === "ED25519" && key !== null && /^[0-9a-f]{64}$/.test(key)) return { keyType: "ed25519", publicKey: key, evmAddress };
  return { keyType: "other", publicKey: null, evmAddress };
}

/** The order of secp256k1: an ECDSA `s` is low when it is at most half of it. */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * True when a 64-byte ECDSA signature `r ‖ s` has a high `s` (over n / 2), or an `s` of zero or
 * past n. For every valid signature, `(r, n − s)` is valid too: refusing the high one leaves one
 * signature per message and key (no malleability), as Ethereum (EIP-2) and Bitcoin (BIP-62) do. The
 * Hiero SDK signs with a low `s` and its `verify` refuses a high one today; this check does not
 * depend on that (red team 2, goal 4, "What remains").
 */
export function ecdsaHighS(signature: Hex): boolean {
  if (!/^0x[0-9a-fA-F]{128}$/.test(signature)) return true;
  const s = BigInt(`0x${signature.slice(66)}`);
  return s === 0n || s > SECP256K1_N >> 1n;
}

/** True when `signature` is the account key's signature of `message` (an ECDSA one with a low `s` only). */
export function verifyOwnerSignature(key: OwnerAccountKey, message: Uint8Array, signature: Hex): boolean {
  if (key.publicKey === null || key.keyType === "other") return false;
  if (key.keyType === "ecdsa" && ecdsaHighS(signature)) return false;
  try {
    const publicKey = key.keyType === "ecdsa" ? PublicKey.fromStringECDSA(key.publicKey) : PublicKey.fromStringED25519(key.publicKey);
    return publicKey.verify(message, hexToBytes(signature));
  } catch {
    return false;
  }
}

/** True when the vault's owner is this account: its EVM address (an ECDSA alias) or its long-zero address. */
export function ownerIsAccount(owner: Address, accountId: string, key: OwnerAccountKey): boolean {
  const o = lower(owner);
  return o === lower(toLongZeroAddress(accountId)) || (key.evmAddress !== null && o === key.evmAddress);
}

/** The id under which a used message is remembered (any second use is refused until it expires). */
export function launchMessageId(launch: Record<string, unknown>, host: string, expiresAt: number): Hex {
  return keccak256CanonicalJson({ domain: LAUNCH_AUTH_DOMAIN, host: lower(host), expiresAt, launch });
}

/** The EVM address of an ECDSA account key (`0x` + 40 lowercase hex), or null for any other key. */
export function ecdsaKeyAddress(key: OwnerAccountKey): Address | null {
  if (key.keyType !== "ecdsa" || key.publicKey === null) return null;
  try {
    return lower(`0x${PublicKey.fromStringECDSA(key.publicKey).toEvmAddress().replace(/^0x/, "")}`);
  } catch {
    return null;
  }
}

/** The address that signed `message` with EIP-191 (`personal_sign` of the bytes), or null. */
export async function eip191Signer(message: Uint8Array, signature: Hex): Promise<Address | null> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  try {
    return lower(await recoverMessageAddress({ message: { raw: message }, signature }));
  } catch {
    return null;
  }
}

/**
 * True when `signature` is an EIP-191 signature of `message` by the account's current ECDSA key
 * (its EVM address, recovered). An account with another key type never matches.
 */
export async function verifyOwnerEip191(key: OwnerAccountKey, message: Uint8Array, signature: Hex): Promise<boolean> {
  const expected = ecdsaKeyAddress(key);
  if (expected === null) return false;
  return (await eip191Signer(message, signature)) === expected;
}
