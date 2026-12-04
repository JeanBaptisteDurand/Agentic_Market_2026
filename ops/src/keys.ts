/**
 * Keys from the environment. A key is read once, and every error says which setting is wrong,
 * never its value: the Hedera SDK's own errors quote the input, so they are never passed on.
 */
import { PrivateKey, PublicKey } from "@hiero-ledger/sdk";
import { isEntityId } from "@am/sdk";
import { OpsError, setting, type Env } from "./env.ts";

export class KeyError extends OpsError {
  override name = "KeyError";
}

/** A key read from a setting: what may be shown (public key, EVM address) and the key itself. */
export type LoadedKey = {
  /** The setting it came from (shown instead of the value). */
  name: string;
  /** Compressed secp256k1 public key, 33 bytes, lowercase hex without 0x (as the mirror node shows it). */
  publicKey: string;
  /** EVM address of the key, lowercase with 0x. */
  evmAddress: `0x${string}`;
  privateKey: PrivateKey;
};

/** Reads an ECDSA (secp256k1) private key, hex (with or without 0x) or DER hex. */
export function readPrivateKey(env: Env, name: string): LoadedKey | null {
  const raw = setting(env, name);
  if (raw === undefined) return null;
  let key: PrivateKey;
  try {
    key = PrivateKey.fromStringECDSA(raw.replace(/^0x/i, ""));
  } catch {
    throw new KeyError(`${name} is not an ECDSA secp256k1 private key (64 hex digits, or DER hex)`);
  }
  return { name, publicKey: key.publicKey.toStringRaw().toLowerCase(), evmAddress: `0x${key.publicKey.toEvmAddress().toLowerCase()}`, privateKey: key };
}

export function requirePrivateKey(env: Env, name: string): LoadedKey {
  const key = readPrivateKey(env, name);
  if (!key) throw new KeyError(`${name} is not set`);
  return key;
}

/** A public key to name in a key list: from a `*_PUBLIC_KEY` setting, else from a private key setting. */
export type PublicKeyRef = { label: string; source: string; publicKey: string };

export function readPublicKey(env: Env, label: string, publicName: string, privateName: string): PublicKeyRef | null {
  const raw = setting(env, publicName);
  if (raw !== undefined) {
    let key: PublicKey;
    try {
      key = PublicKey.fromStringECDSA(raw.replace(/^0x/i, ""));
    } catch {
      throw new KeyError(`${publicName} is not an ECDSA secp256k1 public key (compressed, 33 bytes in hex)`);
    }
    return { label, source: publicName, publicKey: key.toStringRaw().toLowerCase() };
  }
  const priv = readPrivateKey(env, privateName);
  return priv ? { label, source: privateName, publicKey: priv.publicKey } : null;
}

/** A `0.0.x` account id from a setting, checked. */
export function readAccountId(env: Env, name: string): string | null {
  const raw = setting(env, name);
  if (raw === undefined) return null;
  if (!isEntityId(raw)) throw new OpsError(`${name} is not a Hedera account id (0.0.x)`);
  return raw;
}

export function requireAccountId(env: Env, name: string): string {
  const id = readAccountId(env, name);
  if (!id) throw new OpsError(`${name} is not set`);
  return id;
}
